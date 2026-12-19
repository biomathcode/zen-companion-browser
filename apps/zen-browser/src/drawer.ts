import "./ui";
import { FEELING_NAMES, FIGURE_NAMES, PAD_POINTS, registerVisiElements, type FeelingName, type Pad, type VisiFeelingsGraphElement } from "@zen-visi/kit";
import { bindSession, rhythm, subscribeSignals, type CompanionControls, type Session } from "./session";
import type { GlassSettings, SiteColorSettings } from "../electron/glass-css";

registerVisiElements();

interface ZenDrawerBridge extends CompanionControls {
  onCapturing(cb: (active: boolean) => void): void;
  onGuidance(cb: (hint: string) => void): void;
  onPreview(cb: (pixels: Uint8ClampedArray | null) => void): void;
  onDrawerChanged(cb: (open: boolean) => void): void;
  closeDrawer: () => Promise<boolean>;
  suggestButtonOnPage: () => Promise<void>;
  clearPageSuggestion: () => Promise<void>;
  setFigure: (figure: string) => Promise<void>;
  setManualFeeling: (pad: Pad | null) => Promise<void>;
  getGlassSettings: () => Promise<GlassSettings>;
  updateGlassSettings: (patch: Partial<GlassSettings>) => Promise<GlassSettings>;
  getSiteColor: () => Promise<{ origin: string; settings: SiteColorSettings }>;
  updateSiteColor: (patch: Partial<SiteColorSettings>) => Promise<{ origin: string; settings: SiteColorSettings }>;
  onActiveSiteColor: (cb: (state: { origin: string; settings: SiteColorSettings }) => void) => () => void;
  onOpenSiteColor: (cb: () => void) => void;
  saveJournalSession: (entry: {
    durationSec: number;
    kind: "meditation" | "cowork";
    endingFeeling: string;
    avgPulseBpm: number | null;
    avgBreathingBpm: number | null;
    avgHrvRmssdMs: number | null;
  }) => Promise<unknown>;
  onGazeTarget: (cb: (target: { x: number; y: number; label: string } | null) => void) => () => void;
  onGlassChanged: (cb: (settings: GlassSettings) => void) => () => void;
}

declare global {
  interface Window {
    zenDrawer: ZenDrawerBridge;
  }
}

const graph = document.getElementById("feelings-graph") as VisiFeelingsGraphElement;
const moodBadge = document.getElementById("mood-badge") as HTMLSpanElement;
const breathCue = document.getElementById("breath-cue") as HTMLElement;
const meditationTimer = document.getElementById("meditation-timer") as HTMLSpanElement;
const gazeReadout = document.getElementById("gaze-readout") as HTMLElement;

const btnClose = document.getElementById("btn-close") as HTMLButtonElement;
const btnGaze = document.getElementById("btn-gaze") as HTMLButtonElement;
const figureSelect = document.getElementById("figure-select") as HTMLSelectElement;

const themeSelect = document.getElementById("theme-select") as HTMLSelectElement;
const glassModeSelect = document.getElementById("glass-mode") as HTMLSelectElement;
const glassZoomInput = document.getElementById("glass-zoom") as HTMLInputElement;
const glassZoomVal = document.getElementById("glass-zoom-val") as HTMLSpanElement;
const glassOpacityInput = document.getElementById("glass-opacity") as HTMLInputElement;
const glassOpacityVal = document.getElementById("glass-opacity-val") as HTMLSpanElement;
const glassBlurInput = document.getElementById("glass-blur") as HTMLInputElement;
const glassBlurVal = document.getElementById("glass-blur-val") as HTMLSpanElement;
const avatarEyes = document.getElementById("avatar-eyes") as HTMLInputElement;
const avatarMouth = document.getElementById("avatar-mouth") as HTMLInputElement;
const avatarHue = document.getElementById("avatar-hue") as HTMLInputElement;
const avatarHueVal = document.getElementById("avatar-hue-val") as HTMLOutputElement;
const pearlInputs = [1, 2, 3].map(n => document.getElementById(`pearl-${n}`) as HTMLInputElement);
const siteInputs = {
  enabled: document.getElementById("site-color-enabled") as HTMLInputElement,
  hue: document.getElementById("site-hue") as HTMLInputElement,
  saturation: document.getElementById("site-saturation") as HTMLInputElement,
  brightness: document.getElementById("site-brightness") as HTMLInputElement,
  contrast: document.getElementById("site-contrast") as HTMLInputElement,
};
const siteOriginLabel = document.getElementById("site-color-origin") as HTMLElement;

const valPulse = document.getElementById("val-pulse") as HTMLElement;
const valBreath = document.getElementById("val-breath") as HTMLElement;
const valHrv = document.getElementById("val-hrv") as HTMLElement;

const api = window.zenDrawer;
const setup = document.querySelector<HTMLButtonElement>("#setup-camera")!;
setup.onclick = () => void api.openConsent();
const preview = document.querySelector<HTMLCanvasElement>("#preview")!;
preview.width = 320;
preview.height = 180;
const context = preview.getContext("2d")!;
let expiry = 0;
function clearPreview() {
  clearTimeout(expiry);
  context.clearRect(0, 0, preview.width, preview.height);
  preview.hidden = true;
  setup.hidden = false;
}
api.onPreview(pixels => {
  if (!pixels || !panelOpen) return clearPreview();
  context.putImageData(new ImageData(new Uint8ClampedArray(pixels), 320, 180), 0, 0);
  preview.hidden = false;
  setup.hidden = true;
  clearTimeout(expiry);
  expiry = window.setTimeout(clearPreview, 1200);
});
const mood = document.querySelector<HTMLSelectElement>("#mood-select")!;
const still = document.querySelector<HTMLInputElement>("#still")!;
const follow = document.querySelector<HTMLInputElement>("#follow")!;
const signal = document.getElementById("signal")!;
const graphPanel = document.querySelector<HTMLDetailsElement>("#graph-panel")!;
let currentAppearance: GlassSettings | null = null;
let activeSiteOrigin = "";
let activeSiteSettings: SiteColorSettings = { enabled: false, hue: 0, saturation: 100, brightness: 100, contrast: 100 };
let lookingAtSuggestion = false;
let panelOpen = false;
let session: Session = { start: 0, pace: "gentle" };
let timer = 0;
let manual: Pad | null = null;

class Average {
  total = 0;
  count = 0;
  add(value: number | null) {
    if (value !== null) {
      this.total += value;
      this.count++;
    }
  }
  value() {
    return this.count ? Math.round(this.total * 10 / this.count) / 10 : null;
  }
}
const averages = () => ({ pulse: new Average(), rate: new Average(), hrv: new Average() });
let stats = averages();

function tick() {
  const { cue, time } = rhythm(session);
  meditationTimer.textContent = time;
  if (breathCue.textContent !== cue) breathCue.textContent = cue;
}

bindSession(api, (next, previous) => {
  session = next;
  clearInterval(timer);
  if (next.start) {
    stats = averages();
    tick();
    timer = window.setInterval(tick, 250);
  } else if (previous.start) {
    const durationSec = Math.max(1, Math.round((Date.now() - previous.start) / 1000));
    breathCue.textContent = "Session complete";
    meditationTimer.textContent = rhythm(previous).time;
    void api.saveJournalSession({
      durationSec, kind: "meditation", endingFeeling: moodBadge.textContent || "calm",
      avgPulseBpm: stats.pulse.value(), avgBreathingBpm: stats.rate.value(), avgHrvRmssdMs: stats.hrv.value(),
    });
    stats = averages();
  }
});

api.onDrawerChanged(open => {
  panelOpen = open;
  if (!open) clearPreview();
  if (open) {
    btnClose.focus({ preventScroll: true });
    if (graphPanel.open) graph.draw();
  }
});
window.addEventListener("keydown", event => {
  if (event.key === "Escape") void api.closeDrawer();
});
document.getElementById("privacy")!.onclick = () => void api.openConsent();
for (const name of FIGURE_NAMES) figureSelect.add(new Option(name[0].toUpperCase() + name.slice(1), name));
figureSelect.value = "lantern";
mood.add(new Option("Automatic", ""));
for (const name of FEELING_NAMES) mood.add(new Option(name[0].toUpperCase() + name.slice(1), name));
mood.onchange = () => {
  manual = mood.value ? PAD_POINTS[mood.value as FeelingName] : null;
  graph.setPad(manual ?? PAD_POINTS.warm);
  moodBadge.textContent = mood.value || "warm";
  void api.setManualFeeling(manual);
};
still.onchange = () => void api.updateGlassSettings({ still: still.checked });
follow.onchange = () => void api.updateGlassSettings({ follow: follow.checked });

function syncGlassControls(s: GlassSettings): void {
  currentAppearance = s;
  const theme = s.theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  themeSelect.value = theme;
  if (graph.getAttribute("theme") !== theme) graph.setAttribute("theme", theme);

  glassModeSelect.value = s.mode;
  document.getElementById("glass-options")!.hidden = s.mode === "off";
  still.checked = !!s.still;
  follow.checked = s.follow !== false;
  follow.disabled = still.checked;

  const zoom = s.zoom;
  glassZoomInput.value = String(Math.round(zoom * 100));
  glassZoomVal.textContent = `${zoom.toFixed(2)}×`;

  glassOpacityInput.min = s.mode === "behind" ? "70" : "20";
  document.getElementById("surface-note")!.hidden = s.mode !== "behind";
  const pct = Math.max(Number(glassOpacityInput.min), Math.round(s.opacity * 100));
  glassOpacityInput.value = String(pct);
  glassOpacityVal.textContent = `${pct}%`;

  glassBlurInput.value = String(s.blurPx);
  glassBlurVal.textContent = `${s.blurPx}px`;
  avatarEyes.checked = s.showEyes !== false;
  avatarMouth.checked = s.showMouth !== false;
  avatarHue.value = String(s.hueShift ?? 0);
  avatarHueVal.textContent = `${s.hueShift ?? 0}°`;
  const defaults = ["#ffd166", "#6ee7d8", "#f4a6c8"];
  pearlInputs.forEach((input, i) => input.value = s.pearlColors?.[i] || defaults[i]);
}

btnClose.addEventListener("click", () => void window.zenDrawer.closeDrawer());

btnGaze.addEventListener("click", async () => {
  if (lookingAtSuggestion) {
    lookingAtSuggestion = false;
    await window.zenDrawer.clearPageSuggestion();
    gazeReadout.textContent = "";
    btnGaze.textContent = "Highlight a page control";
  } else {
    lookingAtSuggestion = true;
    btnGaze.textContent = "Clear highlight";
    await window.zenDrawer.suggestButtonOnPage();
  }
});

figureSelect.addEventListener("change", () => {
  void window.zenDrawer.setFigure(figureSelect.value);
});

graph.addEventListener("feelings-select", (ev) => {
  const detail = (ev as CustomEvent<{ pad: { pleasure: number; arousal: number; dominance: number }; nearestFeeling: string }>).detail;
  manual = detail.pad;
  mood.value = detail.nearestFeeling;
  moodBadge.textContent = detail.nearestFeeling;
  void window.zenDrawer.setManualFeeling(detail.pad);
});

themeSelect.addEventListener("change", () => {
  void window.zenDrawer.updateGlassSettings({ theme: themeSelect.value as "dark" | "light" });
});
glassModeSelect.addEventListener("change", () => {
  void window.zenDrawer.updateGlassSettings({ mode: glassModeSelect.value as GlassSettings["mode"] });
});
glassZoomInput.addEventListener("input", () => {
  const zoom = Number(glassZoomInput.value) / 100;
  glassZoomVal.textContent = `${zoom.toFixed(2)}×`;
  void window.zenDrawer.updateGlassSettings({ zoom });
});
glassOpacityInput.addEventListener("input", () => {
  const opacity = Number(glassOpacityInput.value) / 100;
  glassOpacityVal.textContent = `${glassOpacityInput.value}%`;
  void window.zenDrawer.updateGlassSettings({ opacity });
});
glassBlurInput.addEventListener("input", () => {
  const blurPx = Number(glassBlurInput.value);
  glassBlurVal.textContent = `${blurPx}px`;
  void window.zenDrawer.updateGlassSettings({ blurPx });
});

avatarEyes.addEventListener("change", () => void api.updateGlassSettings({ showEyes: avatarEyes.checked }));
avatarMouth.addEventListener("change", () => void api.updateGlassSettings({ showMouth: avatarMouth.checked }));
let avatarHueTimer = 0;
avatarHue.addEventListener("input", () => {
  const hueShift = Number(avatarHue.value);
  avatarHueVal.textContent = `${hueShift}°`;
  clearTimeout(avatarHueTimer);
  avatarHueTimer = window.setTimeout(() => void api.updateGlassSettings({ hueShift }), 70);
});
pearlInputs.forEach((input, index) => input.addEventListener("input", () => {
  const colors = [...(currentAppearance?.pearlColors ?? ["", "", ""])] as [string, string, string];
  colors[index] = input.value;
  void api.updateGlassSettings({ pearlColors: colors });
}));
document.getElementById("pearl-auto")!.addEventListener("click", () => {
  void api.updateGlassSettings({ pearlColors: ["", "", ""] });
});

function syncSiteColor(settings: SiteColorSettings, origin = activeSiteOrigin) {
  if (origin !== activeSiteOrigin) clearTimeout(siteColorTimer);
  activeSiteOrigin = origin;
  activeSiteSettings = settings;
  siteOriginLabel.textContent = origin ? `Saved for ${origin}` : "Open a website to tune its colors.";
  const available = Boolean(origin && /^https?:\/\//i.test(origin));
  Object.values(siteInputs).forEach(input => input.disabled = !available);
  siteInputs.enabled.checked = settings.enabled;
  siteInputs.hue.value = String(settings.hue);
  siteInputs.saturation.value = String(settings.saturation);
  siteInputs.brightness.value = String(settings.brightness);
  siteInputs.contrast.value = String(settings.contrast);
  (document.getElementById("site-hue-val") as HTMLOutputElement).textContent = `${settings.hue}°`;
  (document.getElementById("site-saturation-val") as HTMLOutputElement).textContent = `${settings.saturation}%`;
  (document.getElementById("site-brightness-val") as HTMLOutputElement).textContent = `${settings.brightness}%`;
  (document.getElementById("site-contrast-val") as HTMLOutputElement).textContent = `${settings.contrast}%`;
}
let siteColorTimer = 0;
const siteColorPatch = (partial: Partial<SiteColorSettings>) => {
  activeSiteSettings = { ...activeSiteSettings, ...partial };
  clearTimeout(siteColorTimer);
  const origin = activeSiteOrigin;
  const pending = { ...activeSiteSettings };
  siteColorTimer = window.setTimeout(() => {
    void api.updateSiteColor(pending).then(result => {
      if (result.origin === activeSiteOrigin && origin === activeSiteOrigin) syncSiteColor(result.settings, result.origin);
    });
  }, 80);
};
siteInputs.enabled.addEventListener("change", () => siteColorPatch({ enabled: siteInputs.enabled.checked }));
for (const key of ["hue", "saturation", "brightness", "contrast"] as const) {
  siteInputs[key].addEventListener("input", () => {
    const value = Number(siteInputs[key].value);
    activeSiteSettings = { ...activeSiteSettings, [key]: value };
    (document.getElementById(`site-${key}-val`) as HTMLOutputElement).textContent = `${value}${key === "hue" ? "°" : "%"}`;
    siteColorPatch({ [key]: value });
  });
}
document.getElementById("site-color-reset")!.addEventListener("click", () => {
  clearTimeout(siteColorTimer);
  void api.updateSiteColor({ enabled: false, hue: 0, saturation: 100, brightness: 100, contrast: 100 })
    .then(result => syncSiteColor(result.settings, result.origin));
});
api.onActiveSiteColor(({ origin, settings }) => syncSiteColor(settings, origin));
api.onOpenSiteColor(() => {
  const panel = document.getElementById("site-color-panel") as HTMLDetailsElement;
  panel.open = true;
  panel.scrollIntoView({ behavior: "smooth", block: "center" });
  panel.querySelector("summary")?.focus({ preventScroll: true });
});
void api.getSiteColor().then(({ origin, settings }) => syncSiteColor(settings, origin));

let lastDraw = 0;
function reading(node: HTMLElement, value?: number | null) {
  const label = value == null ? "—" : String(Math.round(value));
  if (node.textContent !== label) node.textContent = label;
}
const posture = document.getElementById("posture")!;
const initialPosture = posture.textContent;
const sensorHelp = document.getElementById("sensor-help")!;
let warmupTimer = 0;
let guidance = "";
let hasPulseSample = false;

function stopWarmup() {
  clearTimeout(warmupTimer);
  warmupTimer = 0;
  sensorHelp.hidden = true;
}

api.onCapturing(active => {
  if (!active) {
    hasPulseSample = false;
    stopWarmup();
    return;
  }
  if (warmupTimer) return;
  signal.textContent = "Starting camera…";
  sensorHelp.hidden = false;
  sensorHelp.textContent = "First readings can take about a minute. Keep the camera on.";
  // Slow initialization alone is not a confirmed service failure.
  warmupTimer = window.setTimeout(() => {
    sensorHelp.textContent = hasPulseSample
      ? "Still waiting for a clear signal. Face a soft light and keep your shoulders relaxed."
      : "No pulse samples yet. If framing is good, check your network and retry in Camera settings.";
  }, 75000);
});

api.onGuidance(text => {
  guidance = text;
  posture.textContent = text || "Keep still and breathe normally. Keep your upper chest in view.";
  signal.textContent = text ? "Checking camera view…" : "Waiting for readings…";
  if (text) reading(valBreath);
});
subscribeSignals(api, (snapshot, hint, metrics) => {
  if (hint === "Camera off") {
    guidance = "";
    posture.textContent = initialPosture;
    stopWarmup();
  }
  if (snapshot && metrics) {
    const pending = [];
    const hasPulse = Boolean(metrics.cardio?.pulseRate?.length);
    hasPulseSample ||= hasPulse;
    if (snapshot.pulseRateBpm != null && snapshot.breathingRateBpm != null) stopWarmup();
    if (snapshot.pulseRateBpm == null) pending.push(hasPulse ? "Keep your face still in even light" : "Waiting for pulse");
    if (snapshot.breathingRateBpm == null && !guidance) {
      pending.push(metrics.breathing?.rate?.length ? "Relax your shoulders and breathe normally" : "Waiting for breathing rate");
    }
    hint = pending.join(" · ") || (guidance ? "Pulse available" : "Visi is following your pulse and breathing");
  }
  if (signal.textContent !== hint) signal.textContent = hint;
  reading(valPulse, snapshot?.pulseRateBpm);
  reading(valBreath, snapshot?.breathingRateBpm);
  reading(valHrv, snapshot?.hrvRmssdMs);
  if (!snapshot) {
    if (hint === "Camera off") stats = averages();
    graph.clearTrail();
    graph.setPad(manual ?? PAD_POINTS.warm, false);
    if (!manual) moodBadge.textContent = "warm";
    return;
  }
  if (session.start) {
    stats.pulse.add(snapshot.pulseRateBpm);
    stats.rate.add(snapshot.breathingRateBpm);
    stats.hrv.add(snapshot.hrvRmssdMs);
  }
  if (!manual) {
    if (moodBadge.textContent !== snapshot.nearestFeeling) moodBadge.textContent = snapshot.nearestFeeling;
    if (panelOpen && graphPanel.open && snapshot.timestampMs - lastDraw >= 250) {
      graph.pushSnapshot(snapshot);
      lastDraw = snapshot.timestampMs;
    }
  }
});

window.zenDrawer.onGazeTarget((target) => {
  if (!target) {
    gazeReadout.textContent = lookingAtSuggestion ? "No visible controls found." : "";
    lookingAtSuggestion = false;
    btnGaze.textContent = "Highlight a page control";
    return;
  }
  gazeReadout.textContent = `Looking at suggested element: "${target.label}"`;
});

window.zenDrawer.onGlassChanged((s) => syncGlassControls(s));

void window.zenDrawer.getGlassSettings().then(syncGlassControls);
