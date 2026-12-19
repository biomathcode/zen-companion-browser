import { FEELINGS, FEELING_NAMES, type FeelingName } from "../core/feelings.ts";
import { PAD_POINTS, clampPad, nearestFeeling, sharesAt } from "../core/pad.ts";
import type { Pad } from "../core/types.ts";
import type { AffectSnapshot } from "../spectra/affect-bridge.ts";
import type { VisiAvatarElement } from "./visi-avatar.ts";

const BaseHTMLElement = (typeof HTMLElement !== "undefined" ? HTMLElement : class {}) as typeof HTMLElement;

function rgbString(r: number, g: number, b: number, alpha = 1): string {
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
}

/**
 * `<visi-feelings-graph>` — Interactive PAD (Pleasure × Arousal × Dominance) Feelings Graph.
 * Visualizes the 11 feeling landmarks, weighted active connections (`sharesAt`),
 * and the live biometric trajectory trail. Clicking or dragging emits `feelings-select`.
 */
export class VisiFeelingsGraphElement extends BaseHTMLElement {
  static get observedAttributes(): string[] {
    return ["theme"];
  }

  private readonly root: ShadowRoot;
  private readonly canvas: HTMLCanvasElement;
  private readonly readout: HTMLDivElement;
  private readonly wrap: HTMLDivElement;

  private currentPad: Pad = { pleasure: 0.4, arousal: -0.4, dominance: 0.2 };
  private trail: Pad[] = [];
  private boundAvatar: VisiAvatarElement | null = null;
  private dragging = false;
  private resizeObserver: ResizeObserver | null = null;
  private theme: "dark" | "light" = "dark";

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 190px;
        user-select: none;
        font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .wrap {
        position: relative;
        flex: 1;
        min-height: 150px;
        border-radius: 14px;
        background: rgba(10, 14, 24, 0.72);
        border: 1px solid rgba(148, 163, 184, 0.18);
        overflow: hidden;
      }
      canvas {
        display: block;
        width: 100%;
        height: 100%;
        cursor: crosshair;
        touch-action: none;
      }
      canvas:focus-visible { outline: 3px solid var(--focus, #ffda90); outline-offset: -4px; }
      .readout {
        margin-top: 6px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
        color: rgba(226, 232, 240, 0.85);
        letter-spacing: 0.02em;
      }
    `;

    const wrap = document.createElement("div");
    wrap.className = "wrap";
    this.wrap = wrap;

    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("role", "img");
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("aria-label", "Mood graph. Use left and right for pleasure, up and down for energy.");
    this.canvas.addEventListener("keydown", event => {
      const delta = 0.1;
      const { pleasure, arousal } = this.currentPad;
      switch (event.key) {
        case "ArrowLeft": this.selectPoint(pleasure - delta, arousal); break;
        case "ArrowRight": this.selectPoint(pleasure + delta, arousal); break;
        case "ArrowDown": this.selectPoint(pleasure, arousal - delta); break;
        case "ArrowUp": this.selectPoint(pleasure, arousal + delta); break;
        default: return;
      }
      event.preventDefault();
    });
    wrap.appendChild(this.canvas);

    this.readout = document.createElement("div");
    this.readout.className = "readout";

    this.root.append(style, wrap, this.readout);

    this.canvas.addEventListener("pointerdown", this.onPointerDown);
  }

  connectedCallback(): void {
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.draw());
      this.resizeObserver.observe(this.canvas);
    }
    this.draw();
  }

  disconnectedCallback(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
  }

  attributeChangedCallback(name: string, _oldVal: string | null, newVal: string | null): void {
    if (name === "theme") {
      this.theme = newVal === "light" ? "light" : "dark";
      this.wrap.style.background =
        this.theme === "light" ? "rgba(255, 255, 255, 0.72)" : "rgba(10, 14, 24, 0.72)";
      this.wrap.style.borderColor =
        this.theme === "light" ? "rgba(15, 23, 42, 0.14)" : "rgba(148, 163, 184, 0.18)";
      this.readout.style.color =
        this.theme === "light" ? "rgba(15, 23, 42, 0.85)" : "rgba(226, 232, 240, 0.85)";
      this.draw();
    }
  }

  bindAvatar(avatar: VisiAvatarElement | null): void {
    this.boundAvatar = avatar;
  }

  setPad(pad: Pad, pushTrail = true): void {
    this.currentPad = clampPad(pad);
    if (pushTrail) {
      this.trail.push({ ...this.currentPad });
      if (this.trail.length > 120) this.trail.shift();
    }
    this.draw();
  }

  pushSnapshot(snapshot: AffectSnapshot): void {
    this.setPad(snapshot.pad, true);
  }

  setTrail(points: readonly Pad[]): void {
    this.trail = points.slice(-120).map((p) => clampPad(p));
    if (this.trail.length > 0) {
      this.currentPad = { ...this.trail[this.trail.length - 1] };
    }
    this.draw();
  }

  clearTrail(): void {
    this.trail = [];
    this.draw();
  }

  private readonly onPointerDown = (ev: PointerEvent) => {
    this.dragging = true;
    this.pickFromEvent(ev);
  };

  private readonly onPointerMove = (ev: PointerEvent) => {
    if (!this.dragging) return;
    this.pickFromEvent(ev);
  };

  private readonly onPointerUp = () => {
    this.dragging = false;
  };

  private pickFromEvent(ev: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const padX = 24;
    const padY = 20;
    const innerW = Math.max(1, rect.width - padX * 2);
    const innerH = Math.max(1, rect.height - padY * 2);

    const nx = ((ev.clientX - rect.left - padX) / innerW) * 2 - 1;
    const ny = 1 - ((ev.clientY - rect.top - padY) / innerH) * 2;
    this.selectPoint(nx, ny);
  }

  private selectPoint(pleasure: number, arousal: number): void {
    const nextPad = clampPad({
      pleasure,
      arousal,
      dominance: this.currentPad.dominance,
    });

    this.setPad(nextPad, true);
    if (this.boundAvatar) {
      this.boundAvatar.feel(nextPad, { over: 0.45 });
    }

    const nearest = nearestFeeling(nextPad);
    this.dispatchEvent(
      new CustomEvent("feelings-select", {
        detail: {
          pad: nextPad,
          nearestFeeling: nearest,
          shares: sharesAt(nextPad),
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  draw(): void {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;

    const cssW = this.canvas.clientWidth;
    if (!cssW) return;
    const cssH = this.canvas.clientHeight || 180;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const padX = 24;
    const padY = 20;
    const innerW = cssW - padX * 2;
    const innerH = cssH - padY * 2;
    const toX = (pleasure: number) => padX + ((pleasure + 1) / 2) * innerW;
    const toY = (arousal: number) => padY + ((1 - arousal) / 2) * innerH;

    const isLight = this.theme === "light";

    // Subtle axes + quadrant labels.
    ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.14)" : "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, toY(0));
    ctx.lineTo(cssW - padX, toY(0));
    ctx.moveTo(toX(0), padY);
    ctx.lineTo(toX(0), cssH - padY);
    ctx.stroke();

    ctx.fillStyle = isLight ? "rgba(51, 65, 85, 0.78)" : "#b9c9da";
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Alert", toX(0), 12);
    ctx.fillText("Still", toX(0), cssH - 6);
    ctx.textAlign = "left";
    ctx.fillText("Tense", 4, toY(0) - 4);
    ctx.textAlign = "right";
    ctx.fillText("Pleasant", cssW - 4, toY(0) - 4);

    // Weighted edges from current PAD point to top 3 nearest feeling nodes.
    const shares = sharesAt(this.currentPad);
    const sorted = [...FEELING_NAMES]
      .sort((a, b) => shares[b] - shares[a])
      .slice(0, 4);

    const cx = toX(this.currentPad.pleasure);
    const cy = toY(this.currentPad.arousal);

    for (const name of sorted) {
      const share = shares[name];
      if (share < 0.04) continue;
      const pt = PAD_POINTS[name];
      const ramp = FEELINGS[name].ramp;
      ctx.strokeStyle = rgbString(ramp[6], ramp[7], ramp[8], Math.min(0.85, share * 1.4));
      ctx.lineWidth = 1 + share * 3.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(toX(pt.pleasure), toY(pt.arousal));
      ctx.stroke();
    }

    // Chronological trail of user's affective trajectory.
    if (this.trail.length > 1) {
      for (let i = 1; i < this.trail.length; i++) {
        const prev = this.trail[i - 1];
        const curr = this.trail[i];
        const alpha = 0.08 + (i / this.trail.length) * 0.55;
        ctx.strokeStyle = `rgba(125, 211, 252, ${alpha.toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(toX(prev.pleasure), toY(prev.arousal));
        ctx.lineTo(toX(curr.pleasure), toY(curr.arousal));
        ctx.stroke();
      }
    }

    // Feeling landmark pearls.
    // Opposite dominance values share a position in this 2D projection.
    const positions = new Set<string>();
    for (const name of [...FEELING_NAMES].sort((a, b) => shares[b] - shares[a])) {
      const pt = PAD_POINTS[name];
      const key = pt.pleasure + "," + pt.arousal;
      if (positions.has(key)) continue;
      positions.add(key);
      const x = toX(pt.pleasure);
      const y = toY(pt.arousal);
      const share = shares[name];
      const ramp = FEELINGS[name].ramp;
      const radius = 4 + share * 5 + (pt.dominance + 1) * 1.1;

      ctx.fillStyle = rgbString(ramp[6], ramp[7], ramp[8], 0.35 + share * 0.65);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = rgbString(ramp[12], ramp[13], ramp[14], 0.75);
      ctx.lineWidth = 1;
      ctx.stroke();

      // Label placement (avoid collisions at corners).
      ctx.fillStyle = share > 0.2
        ? (isLight ? "#0f172a" : "#f8fafc")
        : (isLight ? "rgba(51, 65, 85, 0.82)" : "rgba(203, 213, 225, 0.72)");
      ctx.font = share > 0.2 ? "600 11px ui-sans-serif, system-ui, sans-serif" : "11px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = pt.pleasure > 0.5 ? "right" : pt.pleasure < -0.5 ? "left" : "center";
      const labelY = pt.arousal > 0.5 ? y + radius + 11 : y - radius - 5;
      ctx.fillText(name, x, labelY);
    }

    // Current live pearl marker.
    const nearest = nearestFeeling(this.currentPad);
    const activeRamp = FEELINGS[nearest].ramp;
    const glowGrad = ctx.createRadialGradient(cx, cy, 1, cx, cy, 16);
    glowGrad.addColorStop(0, "#ffffff");
    glowGrad.addColorStop(0.4, rgbString(activeRamp[6], activeRamp[7], activeRamp[8], 0.9));
    glowGrad.addColorStop(1, rgbString(activeRamp[6], activeRamp[7], activeRamp[8], 0));
    ctx.fillStyle = glowGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, 16, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    this.readout.innerHTML = `
      <span>Mood: <strong>${nearest}</strong></span>
      <span>P ${this.currentPad.pleasure.toFixed(2)} · A ${this.currentPad.arousal.toFixed(2)} · D ${this.currentPad.dominance.toFixed(2)}</span>
    `;
  }
}
