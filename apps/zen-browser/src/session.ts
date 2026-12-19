import { SpectraAffectBridge, type AffectSnapshot, type SpectraMetricsLike } from "@zen-visi/kit";

export interface Session {
  start: number;
  pace: "gentle" | "even" | "hold";
}

export interface CompanionControls {
  openConsent(): Promise<void>;
  setMeditationActive(active: boolean, pace: string): Promise<void>;
  onMeditationChanged(cb: (state: Session) => void): void;
  onDecodedMetrics(cb: (payload: { metrics: SpectraMetricsLike }) => void): void;
  onReset(cb: (hint: string) => void): void;
}

export function rhythm({ start, pace }: Session, now = Date.now()) {
  const elapsed = Math.max(0, (now - start) / 1000);
  const hold = pace === "hold" ? 2 : 0;
  const exhale = pace === "even" ? 4 : 6;
  const cycle = elapsed % (4 + hold + exhale);
  const cue = cycle < 4 ? "Breathe in" : cycle < 4 + hold ? "Hold gently" : "Breathe out";
  const fraction = cycle < 4 ? cycle / 4 : Math.min(1, 1 - (cycle - 4 - hold) / exhale);
  const remaining = (cycle < 4 ? 4 : cycle < 4 + hold ? 4 + hold : 4 + hold + exhale) - cycle;
  const time = [Math.floor(elapsed / 60), Math.floor(elapsed % 60)].map(n => String(n).padStart(2, "0")).join(":");
  return { cue, phase: (1 - Math.cos(Math.PI * fraction)) / 2, seconds: Math.ceil(remaining), time };
}

export function subscribeSignals(api: CompanionControls, update: (snapshot: AffectSnapshot | null, hint: string, metrics?: SpectraMetricsLike) => void) {
  const bridge = new SpectraAffectBridge();
  let timeout = 0;
  function clear(hint: string) {
    clearTimeout(timeout);
    bridge.reset();
    update(null, hint);
  }
  api.onReset(clear);
  api.onDecodedMetrics(({ metrics }) => {
    clearTimeout(timeout);
    const snapshot = bridge.ingest(metrics);
    const hint = snapshot.hasBreathTrace ? "Following your breath" : "Finding your rhythm…";
    update(snapshot, snapshot.steadyBreathing ? "Steady rhythm" : hint, metrics);
    timeout = window.setTimeout(() => clear("Waiting for a clear signal…"), 2500);
  });
}

export function bindSession(api: CompanionControls, onChange: (state: Session, previous: Session) => void) {
  const pace = document.querySelector<HTMLSelectElement>("#pace")!;
  const button = document.querySelector<HTMLButtonElement>("#btn-meditate")!;
  const label = document.querySelector<HTMLElement>("#session-action")!;
  let session: Session = { start: 0, pace: "gentle" };
  pace.onchange = () => void api.setMeditationActive(false, pace.value);
  button.onclick = () => void api.setMeditationActive(!session.start, pace.value);
  api.onMeditationChanged(next => {
    const previous = session;
    session = next;
    pace.value = next.pace;
    pace.disabled = Boolean(next.start);
    label.textContent = next.start ? "End session" : "Breathe with me";
    document.body.classList.toggle("breathing", Boolean(next.start));
    onChange(next, previous);
  });
}
