import type { AccentName } from "../core/accents.ts";
import { ACTIVITY_NAMES, type Activity } from "../core/activities.ts";
import { towards } from "../core/attention.ts";
import { FEELINGS, FEELING_NAMES, type FeelingName } from "../core/feelings.ts";
import { nearestFeeling, padFor } from "../core/pad.ts";
import { FIGURES, HEAD_LIFT, type FigureName } from "../core/parts/figure.ts";
import { BODIES, type BodyName } from "../core/parts/bodies.ts";
import { HEADS, type HeadName } from "../core/parts/heads.ts";
import { mount, type MountOptions, type Mounted } from "../core/render.ts";
import {
  createVisi,
  type AccentSettings,
  type Form,
  type Preset,
  type VisiState,
  type VisiStore,
} from "../core/state.ts";
import type { Pad, Vec } from "../core/types.ts";
import type { AffectSnapshot } from "../spectra/affect-bridge.ts";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const BaseHTMLElement = (typeof HTMLElement !== "undefined" ? HTMLElement : class {}) as typeof HTMLElement;

function rgbCss(r: number, g: number, b: number, alpha = 1): string {
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
}

/**
 * `<visi-avatar>` — Zero-dependency Web Component wrapping Visi's WebGL character engine,
 * adding bioluminescent Mood Pearls / Breath Aura and cross-window screen gaze helpers.
 */
export class VisiAvatarElement extends BaseHTMLElement {
  static get observedAttributes(): string[] {
    return [
      "figure",
      "head",
      "body",
      "feeling",
      "resting-mood",
      "activity",
      "framing",
      "spikiness",
      "follow-pointer",
      "still",
      "paused",
      "low-power",
      "pearls",
      "breath-phase",
      "eyes",
      "mouth",
      "hue-shift",
      "pearl-colors",
    ];
  }

  private readonly root: ShadowRoot;
  private readonly canvas: HTMLCanvasElement;
  private readonly auraLayer: HTMLDivElement;
  private readonly pearlNodes: HTMLSpanElement[] = [];

  private store: VisiStore;
  private mounted: Mounted | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private mediaQuery: MediaQueryList | null = null;
  private targetVec: Vec | { readonly current: Element | null } | null = null;
  private breathPhase: number | null = null;
  private pulseRateBpm: number | null = null;
  private breathingRateBpm: number | null = null;

  private readonly onMotionChange = () => this.syncMountOptions();

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: block;
        position: relative;
        width: 100%;
        height: 100%;
        contain: layout style;
      }
      .stage {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: visible;
      }
      .pearls {
        position: absolute;
        inset: 0;
        pointer-events: none;
        transition: opacity 400ms ease;
      }
      .pearls[hidden] {
        display: none;
      }
      .pearl {
        position: absolute;
        border-radius: 999px;
        filter: blur(1px);
        opacity: 0.72;
        will-change: transform, background, opacity;
        transition: background 600ms ease;
      }
      canvas {
        position: relative;
        z-index: 1;
        display: block;
        width: 100%;
        height: 100%;
        touch-action: none;
      }
    `;

    const stage = document.createElement("div");
    stage.className = "stage";

    this.auraLayer = document.createElement("div");
    this.auraLayer.className = "pearls";

    // Three floating breath/mood pearls around the character.
    const pearlSpecs = [
      { left: "14%", top: "20%", size: "14px" },
      { left: "80%", top: "26%", size: "10px" },
      { left: "76%", top: "74%", size: "12px" },
    ];
    for (const spec of pearlSpecs) {
      const pearl = document.createElement("span");
      pearl.className = "pearl";
      pearl.style.left = spec.left;
      pearl.style.top = spec.top;
      pearl.style.width = spec.size;
      pearl.style.height = spec.size;
      this.pearlNodes.push(pearl);
      this.auraLayer.appendChild(pearl);
    }

    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", "Zen companion avatar");

    stage.append(this.auraLayer, this.canvas);
    this.root.append(style, stage);

    this.store = this.buildStoreFromAttributes();
  }

  get state(): VisiState {
    return this.store.state;
  }

  get visiStore(): VisiStore {
    return this.store;
  }

  connectedCallback(): void {
    this.mediaQuery = typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia(REDUCED_MOTION)
      : null;
    this.mediaQuery?.addEventListener("change", this.onMotionChange);

    this.bindStore();
    this.mountWebGL();
    this.updatePearls();
  }

  disconnectedCallback(): void {
    this.mediaQuery?.removeEventListener("change", this.onMotionChange);
    this.mediaQuery = null;
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.mounted?.destroy();
    this.mounted = null;
  }

  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void {
    if (oldVal === newVal) return;

    if (name === "follow-pointer") {
      // Recreating store is needed only if followPointer changed after construction.
      const prevState = this.store.state;
      this.store = this.buildStoreFromAttributes();
      this.store.load(prevState);
      if (this.mounted) {
        this.bindStore();
        this.mountWebGL();
      }
      return;
    }

    switch (name) {
      case "figure":
        if (newVal && newVal in FIGURES) this.store.character({ figure: newVal as FigureName });
        break;
      case "head":
        if (newVal && newVal in HEADS) this.store.character({ head: newVal as HeadName });
        break;
      case "body":
        if (newVal && newVal in BODIES) this.store.character({ body: newVal as BodyName });
        break;
      case "feeling":
        this.applyFeelingAttr(newVal);
        break;
      case "resting-mood":
        if (newVal) this.applyRestingAttr(newVal);
        break;
      case "activity":
        if (newVal && (ACTIVITY_NAMES as readonly string[]).includes(newVal)) {
          this.setActivity(newVal as Activity);
        }
        break;
      case "spikiness":
        if (newVal !== null) {
          const n = Number(newVal);
          if (Number.isFinite(n)) this.store.setSpikiness(n);
        }
        break;
      case "framing":
      case "still":
      case "low-power":
      case "paused":
        this.syncMountOptions();
        break;
      case "pearls":
        this.updatePearls();
        break;
      case "breath-phase":
        if (newVal !== null) {
          const n = Number(newVal);
          if (Number.isFinite(n)) this.setBreathPhase(n);
        }
        break;
      case "eyes":
      case "mouth":
      case "hue-shift":
        this.syncMountOptions();
        break;
      case "pearl-colors":
        this.updatePearls();
        break;
    }
  }

  feel(
    feeling: FeelingName | Pad | null,
    options?: { hold?: number; over?: number; settleMotion?: boolean },
  ): void {
    this.store.feel(feeling, options);
  }

  setRestingMood(mood: FeelingName | Pad): void {
    this.store.setRestingMood(mood);
  }

  setActivity(activity: Activity): void {
    switch (activity) {
      case "idle":
        this.store.idle();
        break;
      case "listening":
        this.store.listen();
        break;
      case "thinking":
        this.store.think();
        break;
      case "speaking":
        this.store.speak();
        break;
      case "working":
        this.store.work();
        break;
    }
  }

  accent(kind?: AccentName, settings?: AccentSettings): void {
    this.store.accent(kind, settings);
  }

  character(next: { figure?: FigureName; head?: HeadName; body?: BodyName }): void {
    this.store.character(next);
  }

  setSpikiness(value: number): void {
    this.store.setSpikiness(value);
  }

  form(nextForm: Form): void {
    this.store.form(nextForm);
  }

  load(preset: Preset | VisiState): void {
    this.store.load(preset);
  }

  /** Direct the avatar's gaze to a point in viewport/client coordinates (px). */
  lookAtScreenPoint(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const framing = this.getAttribute("framing") === "face" ? "face" : "bust";
    const lift = framing === "face" ? 0 : HEAD_LIFT;
    this.targetVec = towards(
      { x: clientX - rect.left, y: clientY - rect.top },
      { width: rect.width, height: rect.height },
      lift,
    );
    this.syncMountOptions();
  }

  /** Direct the avatar's gaze at a DOM element in the same document. */
  lookAtElement(element: Element | null): void {
    this.targetVec = element ? { current: element } : null;
    this.syncMountOptions();
  }

  /** Direct the avatar's gaze using normalized coordinates (-1..1). */
  lookAtNormalized(vec: Vec | null): void {
    this.targetVec = vec;
    this.syncMountOptions();
  }

  clearTarget(): void {
    this.targetVec = null;
    this.syncMountOptions();
  }

  /** Update breath phase (0 = exhaled/rest, 1 = full inhale) to animate mood pearls & gentle lift. */
  setBreathPhase(phase: number | null): void {
    const next = phase != null && Number.isFinite(phase) ? Math.min(1, Math.max(0, phase)) : null;
    if (this.breathPhase === next) return;
    this.breathPhase = next;
    if (this.currentMountOptions().still) return;
    this.syncMountOptions();
    this.updatePearls();
  }

  /** Keep measured rhythms independent of the selected mood. */
  setVitalSignals(snapshot: Pick<AffectSnapshot, "pulseRateBpm" | "breathingRateBpm" | "animation" | "hasBreathTrace" | "breathPhase"> | null, guided = false): void {
    const rates = snapshot?.animation ?? snapshot;
    const pulse = rates?.pulseRateBpm ?? null;
    const breathing = rates?.breathingRateBpm ?? null;
    const changed = this.pulseRateBpm !== pulse || this.breathingRateBpm !== breathing;
    this.pulseRateBpm = pulse;
    this.breathingRateBpm = breathing;
    const previous = this.breathPhase;
    if (snapshot?.hasBreathTrace) this.setBreathPhase(snapshot.breathPhase);
    else if (!guided || breathing != null) this.setBreathPhase(null);
    if (changed && previous === this.breathPhase) this.syncMountOptions();
  }

  /** Convenience helper to drive the avatar directly from `SpectraAffectBridge.ingest()`. */
  applyAffectSnapshot(snapshot: AffectSnapshot, options: { meditationActive?: boolean } = {}): void {
    this.store.feel(snapshot.pad, { over: 1.1, settleMotion: true });
    if (!options.meditationActive && this.store.state.activity !== snapshot.recommendedActivity) {
      this.setActivity(snapshot.recommendedActivity);
    }
    if (snapshot.recommendedAccent && this.store.state.activity === "listening") {
      try {
        this.store.accent(snapshot.recommendedAccent, { size: 0.85 });
      } catch {
        // Ignore accent if activity transitioned between checks.
      }
    }
    this.setVitalSignals(snapshot, options.meditationActive);
  }

  private buildStoreFromAttributes(): VisiStore {
    const figAttr = this.getAttribute("figure");
    const headAttr = this.getAttribute("head");
    const bodyAttr = this.getAttribute("body");
    const figure: FigureName =
      figAttr && figAttr in FIGURES ? (figAttr as FigureName) : "lantern";
    const head = headAttr && headAttr in HEADS ? (headAttr as HeadName) : undefined;
    const body = bodyAttr && bodyAttr in BODIES ? (bodyAttr as BodyName) : undefined;

    const restAttr = this.getAttribute("resting-mood");
    const restingMood =
      restAttr && (FEELING_NAMES as readonly string[]).includes(restAttr)
        ? (restAttr as FeelingName)
        : "calm";

    const spikinessAttr = this.getAttribute("spikiness");
    const spikiness = spikinessAttr !== null && Number.isFinite(Number(spikinessAttr))
      ? Number(spikinessAttr)
      : 0.22;

    const followPointer = this.getAttribute("follow-pointer") !== "false";

    const store = createVisi({
      figure,
      ...(head ? { head } : {}),
      ...(body ? { body } : {}),
      restingMood,
      spikiness,
      followPointer,
      ballWhileWorking: true,
    });

    const actAttr = this.getAttribute("activity");
    if (actAttr && (ACTIVITY_NAMES as readonly string[]).includes(actAttr)) {
      if (actAttr === "listening") store.listen();
      else if (actAttr === "thinking") store.think();
      else if (actAttr === "speaking") store.speak();
      else if (actAttr === "working") store.work();
    }

    const feelAttr = this.getAttribute("feeling");
    if (feelAttr) {
      try {
        if ((FEELING_NAMES as readonly string[]).includes(feelAttr)) {
          store.feel(feelAttr as FeelingName);
        } else if (feelAttr.trim().startsWith("{")) {
          store.feel(JSON.parse(feelAttr) as Pad);
        }
      } catch {
        // Ignore malformed initial feeling attribute.
      }
    }

    return store;
  }

  private applyFeelingAttr(val: string | null): void {
    if (!val) {
      this.store.feel(null);
      return;
    }
    if ((FEELING_NAMES as readonly string[]).includes(val)) {
      this.store.feel(val as FeelingName);
      return;
    }
    try {
      const parsed = JSON.parse(val) as Pad;
      if (typeof parsed?.pleasure === "number") {
        this.store.feel(parsed);
      }
    } catch {
      // Ignore invalid JSON.
    }
  }

  private applyRestingAttr(val: string): void {
    if ((FEELING_NAMES as readonly string[]).includes(val)) {
      this.store.setRestingMood(val as FeelingName);
      return;
    }
    try {
      const parsed = JSON.parse(val) as Pad;
      if (typeof parsed?.pleasure === "number") {
        this.store.setRestingMood(parsed);
      }
    } catch {
      // Ignore invalid JSON.
    }
  }

  private bindStore(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = this.store.subscribe(() => {
      this.updatePearls();
      this.dispatchEvent(
        new CustomEvent("visi-state-change", {
          detail: this.store.state,
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  private mountWebGL(): void {
    this.mounted?.destroy();
    this.mounted = null;
    try {
      this.mounted = mount(this.canvas, this.store, this.currentMountOptions());
    } catch (err) {
      console.error("[visi-avatar] WebGL mount failed:", err);
    }
  }

  private currentMountOptions(): MountOptions {
    const framing = this.getAttribute("framing") === "face" ? "face" : "bust";
    const stillAttr = this.hasAttribute("still") && this.getAttribute("still") !== "false";
    const reduced = this.mediaQuery?.matches ?? false;
    return {
      framing,
      still: stillAttr || reduced,
      target: stillAttr || reduced ? null : this.targetVec,
      paused: this.hasAttribute("paused"),
      maxFps: this.hasAttribute("low-power") ? 20 : 30,
      maxPixels: this.hasAttribute("low-power") ? 230400 : 720000,
      breathPhase: this.breathPhase,
      pulseRateBpm: this.pulseRateBpm,
      breathingRateBpm: this.breathingRateBpm,
      showEyes: this.getAttribute("eyes") !== "false",
      showMouth: this.getAttribute("mouth") !== "false",
      hueShift: Number(this.getAttribute("hue-shift") || 0) || 0,
    };
  }

  private syncMountOptions(): void {
    this.mounted?.update(this.currentMountOptions());
  }

  private updatePearls(): void {
    const showPearls = this.getAttribute("pearls") !== "false";
    this.auraLayer.hidden = !showPearls;
    if (!showPearls) return;

    const point = this.store.state.feeling ?? this.store.state.restingMood;
    const nearest = nearestFeeling(point);
    const ramp = FEELINGS[nearest].ramp;
    const c1 = rgbCss(ramp[0], ramp[1], ramp[2], 0.8);
    const c2 = rgbCss(ramp[6], ramp[7], ramp[8], 0.72);
    const c3 = rgbCss(ramp[12], ramp[13], ramp[14], 0.75);
    const custom = (this.getAttribute("pearl-colors") || "").split(",").map(value => value.trim());
    const colors = [c1, c2, c3].map((fallback, index) =>
      /^#[0-9a-f]{6}$/i.test(custom[index] || "") ? custom[index] : fallback);

    const phase = this.currentMountOptions().still ? 0.5 : this.breathPhase ?? 0.5;
    const scale = 0.85 + phase * 0.45;
    const drift = (phase - 0.5) * 10;

    this.pearlNodes.forEach((node, idx) => {
      const sign = idx % 2 === 0 ? -1 : 1;
      node.style.background = `radial-gradient(circle at 30% 30%, #ffffffcc, ${colors[idx]})`;
      node.style.boxShadow = `0 0 18px ${colors[idx]}`;
      node.style.transform = `translate3d(${sign * drift * 0.5}px, ${-drift}px, 0) scale(${scale})`;
    });
  }
}

export { padFor };
