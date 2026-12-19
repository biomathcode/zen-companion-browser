import "./ui";
import { fitReplay } from "./replay";
import type { RhythmPoint } from "../electron/journal-store";
import { FEELINGS, nearestFeeling, registerVisiElements, type AffectSnapshot, type Pad, type VisiAvatarElement } from "@zen-visi/kit";
import { bindSession, rhythm, subscribeSignals, type CompanionControls, type Session } from "./session";
import type { GlassSettings } from "../electron/glass-css";

interface Companion extends CompanionControls {
  toggleDrawer(): Promise<boolean>;
  onResetHome(cb: () => void): void;
  onPreviousRhythm(cb: (points: RhythmPoint[]) => void): void;
  onCapturing(cb: (active: boolean) => void): void;
  onScene(cb: (scene: { atHome: boolean; paused: boolean; docked: boolean }) => void): void;
  onPointerMove(cb: (pos: { x: number; y: number }) => void): void;
  onGazeTarget(cb: (pos: { x: number; y: number } | null) => void): void;
  onGlassChanged(cb: (settings: GlassSettings) => void): void;
  onFigureChanged(cb: (figure: string) => void): void;
  onManualFeeling(cb: (pad: Pad | null) => void): void;
}

declare global { interface Window { zenCompanion: Companion } }

registerVisiElements();
const api = window.zenCompanion;
const avatar = document.querySelector<VisiAvatarElement>("#avatar")!;
const greeting = document.querySelector<HTMLElement>("#greeting")!;
const caption = document.querySelector<HTMLElement>("#caption")!;
const signal = document.querySelector<HTMLElement>("#signal")!;
const orbit = document.querySelector<HTMLElement>(".orbit")!;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let guidance: Session = { start: 0, pace: "gentle" };
let timer = 0;
let paused = false;
let atHome = true;
let follow = true;
let locked = false;
let latest: AffectSnapshot | null = null;
let zoom = 1;
let drawnMood = "";

function aura(pad: Pad) {
  const mood = nearestFeeling(pad);
  if (mood === drawnMood) return;
  drawnMood = mood;
  const ramp = FEELINGS[mood].ramp;
  const rgb = ramp.slice(6, 9).map(value => Math.round(value * 255));
  document.body.style.setProperty("--aura", `rgb(${rgb.join(",")})`);
}

function guide() {
  const { phase, cue, seconds, time } = rhythm(guidance);
  if (greeting.textContent !== cue) greeting.textContent = cue;
  const detail = `${seconds}s  ·  ${time} elapsed`;
  if (caption.textContent !== detail) caption.textContent = detail;
  if (avatar.hasAttribute("still") || reducedMotion.matches) {
    orbit.style.transform = "";
    return;
  }
  if (!latest?.hasBreathTrace && latest?.breathingRateBpm == null) avatar.setBreathPhase(phase);
  orbit.style.transform = `scale(${0.91 + phase * 0.17})`;
}

let replay: ReturnType<typeof fitReplay> | null = null;
let capturing = false;
let replayStart = 0;
function playPrevious() {
  if (replay && !capturing && !latest && !guidance.start && !paused &&
      !avatar.hasAttribute("still") && !reducedMotion.matches) {
    avatar.setVitalSignals(replay(performance.now() - replayStart));
    return true;
  }
  return false;
}

function syncScene() {
  document.body.classList.toggle("browsing", !atHome);
  document.body.style.setProperty("--zoom", String(atHome ? 1 + (zoom - 1) * 0.18 : zoom));
  avatar.toggleAttribute("paused", paused);
  clearInterval(timer);
  if (!latest && !guidance.start) avatar.setVitalSignals(null);
  if (playPrevious()) {
    timer = window.setInterval(playPrevious, 100);
  } else if (guidance.start && !paused) {
    guide();
    timer = window.setInterval(guide, reducedMotion.matches || avatar.hasAttribute("still") ? 200 : 50);
  }
}

api.onPreviousRhythm(points => {
  replay = points.length ? fitReplay(points) : null;
  replayStart = performance.now();
  syncScene();
});
api.onCapturing(active => {
  capturing = active;
  avatar.toggleAttribute("low-power", active);
  syncScene();
});
api.onScene(scene => {
  document.body.classList.toggle("docked", scene.docked);
  atHome = scene.atHome;
  paused = scene.paused;
  syncScene();
});
api.onGlassChanged(settings => {
  follow = settings.follow !== false;
  zoom = settings.zoom;
  avatar.toggleAttribute("still", Boolean(settings.still));
  avatar.setAttribute("eyes", String(settings.showEyes !== false));
  avatar.setAttribute("mouth", String(settings.showMouth !== false));
  avatar.setAttribute("hue-shift", String(settings.hueShift ?? 0));
  avatar.setAttribute("pearl-colors", (settings.pearlColors ?? ["", "", ""]).join(","));
  if (!follow || settings.still) avatar.clearTarget();
  document.body.style.setProperty("--blur", settings.blurPx + "px");
  document.body.style.setProperty("--page", settings.theme === "light" ? "#eaf5f3" : "#091722");
  syncScene();
});
reducedMotion.addEventListener("change", syncScene);
api.onFigureChanged(figure => avatar.setAttribute("figure", figure));
let manual: Pad | null = null;
api.onManualFeeling(pad => {
  manual = pad;
  syncMood();
});

function look(x: number, y: number) {
  if (locked || !follow || paused || guidance.start || reducedMotion.matches || avatar.hasAttribute("still")) return;
  avatar.lookAtScreenPoint(x, y);
}
window.addEventListener("pointermove", event => look(event.clientX, event.clientY));
document.documentElement.addEventListener("pointerleave", () => avatar.clearTarget());
api.onPointerMove(({ x, y }) => look(x, y));
api.onGazeTarget(target => {
  locked = Boolean(target);
  if (target && !guidance.start) avatar.lookAtScreenPoint(target.x, target.y);
  else avatar.clearTarget();
});

function syncMood() {
  if (manual) {
    avatar.feel(manual, { over: 0.6 });
    aura(manual);
    avatar.setVitalSignals(latest, Boolean(guidance.start));
  } else if (latest) {
    avatar.applyAffectSnapshot(latest, { meditationActive: Boolean(guidance.start) });
    aura(latest.pad);
  } else {
    avatar.setActivity("idle");
    avatar.feel(guidance.start ? "calm" : null, { over: 1 });
    aura(avatar.state.feeling ?? avatar.state.restingMood);
    avatar.setVitalSignals(null, Boolean(guidance.start));
  }
  if (!latest) playPrevious();
}

subscribeSignals(api, (snapshot, hint) => {
  latest = snapshot;
  let label = hint === "Camera off" ? "Camera off · Privacy" : hint;
  if (snapshot?.steadyBreathing) label = "Steady rhythm · Camera on";
  else if (snapshot && guidance.start) label = "Camera on · Guided pace";
  else if (snapshot?.hasBreathTrace && snapshot.breathingRateBpm != null) {
    label = "Following your breath · " + Math.round(snapshot.breathingRateBpm) + " / min";
  }
  if (signal.textContent !== label) signal.textContent = label;
  syncMood();
});

bindSession(api, (next, previous) => {
  guidance = next;
  if (next.start) {
    avatar.clearTarget();
    avatar.setActivity("idle");
  } else if (previous.start) {
    greeting.textContent = "Welcome back.";
    caption.textContent = `You spent ${rhythm(previous).time} breathing with Visi.`;
    orbit.style.transform = "";
  }
  syncMood();
  syncScene();
});

document.getElementById("privacy")!.onclick = () => void api.openConsent();
document.getElementById("customize")!.onclick = () => void api.toggleDrawer();

const message = document.querySelector<HTMLInputElement>("#message")!;
const conversation = document.getElementById("conversation")!;
const messages = document.getElementById("messages")!;
const prompts = [
  "Which part of that would you like to give more space to?",
  "What’s one small thing you could set aside for now?",
  "Take a moment to notice the room around you. What catches your eye?",
  "What would feel kind to yourself right now?",
];

function reply(text: string) {
  if (/\b(happy|great|joy|excited|wonderful)\b/i.test(text)) return "I’m glad to hear it. What’s a detail you’d like to remember?";
  if (/\b(tired|sleepy|exhausted)\b/i.test(text)) return "We can take it slowly. Would a quiet minute feel good?";
  if (/\b(worried|overwhelmed|anxious|stress(ed)?|angry)\b/i.test(text)) return "That sounds like a lot to carry. What can wait until later?";
  if (/\b(sad|lonely|upset)\b/i.test(text)) return "That sounds hard. Is there someone you’d like to talk to today?";
  if (/\b(hi|hello|hey)\b/i.test(text)) return "Hello! What’s on your mind today?";
  if (/\b(breath(e|ing)?|relax)\b/i.test(text)) return guidance.start ? "Follow the ring at your own pace." : "Choose a rhythm above, then press “Breathe with me” whenever you’re ready.";
  return prompts[(messages.childElementCount / 2) % prompts.length];
}

document.getElementById("chat")!.onsubmit = event => {
  event.preventDefault();
  const text = message.value.trim();
  if (!text) return;
  conversation.hidden = false;
  for (const line of ["You · " + text, "Visi · " + reply(text)]) {
    const p = document.createElement("p");
    p.textContent = line;
    messages.append(p);
  }
  messages.scrollTop = messages.scrollHeight;
  message.value = "";
  message.focus();
  if (!guidance.start && !latest && !manual) avatar.feel("delighted", { hold: 1.6, over: 0.6 });
};
api.onResetHome(() => {
  if (guidance.start) guide();
  else {
    greeting.textContent = "Take a moment.";
    caption.textContent = "I’m Visi, your breathing companion.";
  }
  avatar.clearTarget();
  window.scrollTo(0, 0);
});
document.getElementById("clear")!.onclick = () => {
  messages.replaceChildren();
  conversation.hidden = true;
  message.focus();
};
