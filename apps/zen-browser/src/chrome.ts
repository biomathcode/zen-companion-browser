import {
  ProcessingStatus,
  SmartSpectraErrorCode as SDKError,
  SmartSpectraSDK,
  ValidationCode,
  MetricType,
} from "@smartspectra/node-sdk/renderer";

import { icon } from "./ui";
import { rhythm, type Session } from "./session";

interface ConsentState {
  decided: boolean;
  cameraConsent: boolean;
  localJournalConsent: boolean;
  telemetryOptIn: boolean;
  autoResumeOnLaunch: boolean;
}

interface ZenShellBridge {
  preview(pixels: Uint8ClampedArray | null): void;
  onFocusUrl(cb: () => void): void;
  onMeditationChanged(cb: (state: Session) => void): void;
  navigate: (url: string) => Promise<void>;
  back: () => Promise<void>;
  forward: () => Promise<void>;
  reload: () => Promise<void>;
  newTab: () => Promise<void>;
  activateTab: (id: number) => Promise<void>;
  closeTab: (id: number) => Promise<void>;
  getConsent: () => Promise<ConsentState>;
  updateConsent: (patch: Partial<ConsentState>) => Promise<ConsentState>;
  revokeConsent: () => Promise<ConsentState>;
  toggleDrawer: () => Promise<boolean>;
  openSiteColorControls: () => Promise<void>;
  getGlassSettings: () => Promise<{ theme: string; mode: string; opacity: number; blurPx: number; zoom: number }>;
  updateGlassSettings: (patch: { theme?: string; mode?: string; opacity?: number; blurPx?: number; zoom?: number }) => Promise<{ theme: string; mode: string; opacity: number; blurPx: number; zoom: number }>;
  setModalOpen: (open: boolean) => Promise<void>;
  listJournal: () => Promise<Array<{ endedAt: string; kind: string; durationSec: number; endingFeeling: string }>>;
  wipeJournal: () => Promise<boolean>;
  onTabState: (cb: (s: { url: string; title: string; canGoBack: boolean; canGoForward: boolean; tabs: Array<{ id: number; title: string; active: boolean }> }) => void) => () => void;
  onSensingCommand: (cb: (cmd: { action: "pause" | "open-consent" }) => void) => () => void;
  onDrawerChanged: (cb: (open: boolean) => void) => () => void;
  onGlassChanged: (cb: (settings: { theme: string; mode: string; opacity: number; blurPx: number; zoom: number }) => void) => () => void;
}

declare global {
  interface Window {
    zenShell: ZenShellBridge;
  }
}

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const btnBack = el<HTMLButtonElement>("btn-back");
const btnForward = el<HTMLButtonElement>("btn-forward");
const btnReload = el<HTMLButtonElement>("btn-reload");
const btnHome = el<HTMLButtonElement>("btn-home");
const urlForm = el<HTMLFormElement>("url-form");
const urlInput = el<HTMLInputElement>("url-input");
const btnTheme = el<HTMLButtonElement>("btn-theme");
const btnDrawer = el<HTMLButtonElement>("btn-drawer");
const btnColors = el<HTMLButtonElement>("btn-colors");
const btnPause = el<HTMLButtonElement>("btn-pause");
const btnPrivacy = el<HTMLButtonElement>("btn-privacy");
const sensingDot = el<HTMLSpanElement>("sensing-dot");
const sensingLabel = el<HTMLSpanElement>("sensing-label");

const modal = el<HTMLDialogElement>("consent-modal");
const btnCloseModal = el<HTMLButtonElement>("btn-close-modal");
const optCamera = el<HTMLInputElement>("opt-camera");
const optRatesOnly = el<HTMLInputElement>("opt-rates-only");
let ratesOnly = false;
const optJournal = el<HTMLInputElement>("opt-journal");
const optTelemetry = el<HTMLInputElement>("opt-telemetry");
const selfViewVideo = el<HTMLVideoElement>("self-view-video");
const validationHint = el<HTMLSpanElement>("validation-hint");
const statusText = el<HTMLSpanElement>("status-text");
const journalBox = el<HTMLDivElement>("journal-box");
const btnRevoke = el<HTMLButtonElement>("btn-revoke");
const btnManualOnly = el<HTMLButtonElement>("btn-manual-only");
const btnSaveConsent = el<HTMLButtonElement>("btn-save-consent");

let sdk: SmartSpectraSDK | null = null;
let currentStream: MediaStream | null = null;
let generation = 0;
let running = false;
let consent: ConsentState = {
  decided: false,
  cameraConsent: false,
  localJournalConsent: false,
  telemetryOptIn: false,
  autoResumeOnLaunch: false,
};

let currentTheme = "dark";
function applyThemeToChrome(theme: string) {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  const dark = theme === "dark";
  icon(btnTheme, dark ? "sun" : "moon");
  btnTheme.title = dark ? "Switch to light theme" : "Switch to dark theme";
  btnTheme.setAttribute("aria-label", btnTheme.title);
}

function showState(state: "live" | "starting" | "error" | "off" | "paused", detail = "") {
  const labels = {
    live: "Camera on", starting: "Starting camera", error: "Camera error", off: "Camera off", paused: "Camera paused",
  };
  sensingDot.className = state;
  sensingLabel.textContent = labels[state];
  statusText.textContent = labels[state];
  el("action").textContent = running ? "Stop" : state === "error" ? "Retry" : consent.cameraConsent ? "Start" : "";
  validationHint.textContent = detail;
  btnPause.title = detail || (running ? "Stop camera" : "Camera settings");
  btnPause.setAttribute("aria-haspopup", running ? "false" : "dialog");
  selfViewVideo.hidden = !currentStream;
  el("retry-camera").hidden = state !== "error" && state !== "live";
  el("stop-preview").hidden = !running;
  el("peek").hidden = !running && !detail;
}

async function openModal(open: boolean) {
  if (open === modal.open) return;
  if (!open) {
    modal.close();
    return;
  }
  optRatesOnly.checked = ratesOnly;
  syncFormFromConsent(consent);
  if (!running) {
    // Camera permission is reconfirmed for every new session, even if it was
    // approved in an earlier session.
    optCamera.checked = false;
    optTelemetry.checked = false;
    syncOptions();
  }
  await window.zenShell.setModalOpen(true);
  if (modal.open) return;
  modal.showModal();
  modal.classList.add("open");
  modal.scrollTop = 0;
  await refreshJournalView();
}

modal.onclose = () => {
  modal.classList.remove("open");
  void window.zenShell.setModalOpen(false);
  btnPrivacy.focus();
};

async function refreshJournalView() {
  const items = await window.zenShell.listJournal();
  journalBox.textContent = consent.localJournalConsent ? "No sessions yet." : "Saving is off.";
  if (!items.length) return;
  journalBox.replaceChildren();
  for (const item of items.slice(0, 6)) {
    const line = document.createElement("p");
    line.textContent = new Date(item.endedAt).toLocaleString() + " · " + item.durationSec + "s · " + item.endingFeeling;
    journalBox.append(line);
  }
}

const previewCanvas = document.createElement("canvas");
previewCanvas.width = 320;
previewCanvas.height = 180;
let previewTimer = 0;
function syncPreview() {
  clearInterval(previewTimer);
  previewCanvas.width = 320;
  window.zenShell.preview(null);
  if (!currentStream || btnDrawer.getAttribute("aria-expanded") !== "true") return;
  const ctx = previewCanvas.getContext("2d", { willReadFrequently: true })!;
  previewTimer = window.setInterval(() => {
    if (selfViewVideo.readyState < 2 || modal.open) return;
    const scale = Math.min(320 / selfViewVideo.videoWidth, 180 / selfViewVideo.videoHeight);
    const w = selfViewVideo.videoWidth * scale, h = selfViewVideo.videoHeight * scale;
    ctx.clearRect(0, 0, 320, 180);
    ctx.drawImage(selfViewVideo, (320 - w) / 2, (180 - h) / 2, w, h);
    window.zenShell.preview(ctx.getImageData(0, 0, 320, 180).data);
  }, 125);
}

function stopCameraSensing(error = "") {
  ++generation;
  running = false;
  const previous = sdk;
  sdk = null;
  currentStream?.getTracks().forEach(track => track.stop());
  currentStream = null;
  selfViewVideo.srcObject = null;
  syncPreview();
  previous?.destroy();
  showState(error ? "error" : consent.cameraConsent ? "paused" : "off", error);
}

function cameraError(code: unknown, message: string) {
  switch (code) {
    case SDKError.kAuthenticationFailed: return "SmartSpectra authentication failed. Check PRESAGE_API_KEY in .env and restart the app.";
    case SDKError.kMetricNotAuthorized: return "This key lacks access to a requested reading. Check metric access in the Presage account.";
    case SDKError.kCreditExhausted: return "SmartSpectra credits are exhausted. Check the Presage account balance.";
    case SDKError.kNetworkError: return "SmartSpectra could not connect. Try a stable network and check VPN or firewall restrictions.";
    case SDKError.kServerError: return "Presage could not process the request. Wait a minute and retry.";
    case SDKError.kProcessingFailed: return "SmartSpectra stopped processing. If device pairing or model loading timed out, switch networks and retry.";
    case SDKError.kSustainedLowFrameRate: return "Camera frame rate stayed too low. Close busy apps, add light and retry with only pulse and breathing.";
  }
  return message;
}

async function startCameraSensing() {
  if (!consent.cameraConsent || running) return;
  const request = ++generation;
  running = true;
  showState("starting");
  const fail = (message: string) => {
    if (generation !== request) return;
    stopCameraSensing(message);
    void openModal(true);
  };
  try {
    // Own the source so cancellation while the OS permission prompt is open
    // can release a late stream before it reaches the SDK.
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: "user" },
      audio: false,
    });
    if (request !== generation || !consent.cameraConsent) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    currentStream = stream;
    selfViewVideo.srcObject = stream;
    syncPreview();
    stream.getVideoTracks()[0].onended = () => fail("Camera disconnected. Reconnect it and retry.");
    showState("starting", "Keep your face and shoulders in view.");
    sdk = new SmartSpectraSDK({
      requestedMetrics: [MetricType.CHEST_BREATHING, MetricType.ABDOMEN_BREATHING, MetricType.BREATHING_RATE,
        MetricType.PULSE_RATE, ...(ratesOnly ? [] : [MetricType.HRV, MetricType.TALKING, MetricType.EXPRESSIONS])],
      enableTelemetry: consent.telemetryOptIn,
    });
    sdk.useMediaStream(stream);
    sdk.on("processingStatus", status => {
      if (generation !== request) return;
      if (status === ProcessingStatus.kRunning) showState("live", "Finding your rhythm…");
      // Allow the SDK's specific error to arrive before falling back to a generic status.
      if (status === ProcessingStatus.kError) window.setTimeout(() => {
        if (generation === request && sdk?.processingStatus === ProcessingStatus.kError) fail("Sensing stopped. Check camera access and connectivity.");
      }, 500);
    });
    sdk.on("validationStatus", (code, _ts, hint) => {
      if (request !== generation) return;
      const text = code === ValidationCode.kOk ? "Face in view" : hint || "Keep your face and shoulders in view.";
      validationHint.textContent = text;
      btnPause.title = text + " · Stop camera";
    });
    sdk.on("error", (code, message, retryable) => {
      if (request !== generation) return;
      const detail = cameraError(code, message);
      // A transient event needn't destroy a running session and cancel its model load.
      const transient = code === SDKError.kTimestampGap || code === SDKError.kNonMonotonicTimestamp ||
        code === SDKError.kNetworkError || code === SDKError.kServerError;
      if (retryable && transient && sdk?.processingStatus === ProcessingStatus.kRunning) {
        validationHint.textContent = detail;
        btnPause.title = detail + " · Stop camera";
        return;
      }
      fail(detail);
    });
    await sdk.start();
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotAllowedError") {
      fail("Allow camera access for this app in system privacy settings, then retry.");
    } else {
      fail(cameraError((err as { code?: number })?.code, err instanceof Error ? err.message : String(err)));
    }
  }
}

function syncOptions() {
  el<HTMLButtonElement>("retry-camera").disabled = !optCamera.checked;
  optRatesOnly.disabled = !optCamera.checked;
  optTelemetry.disabled = !optCamera.checked;
  if (!optCamera.checked) optTelemetry.checked = false;
  btnSaveConsent.textContent = optCamera.checked
    ? running ? "Save choices" : "Agree and start camera"
    : "Save choices";
}
function syncFormFromConsent(next: ConsentState) {
  consent = next;
  optCamera.checked = next.cameraConsent;
  optJournal.checked = next.localJournalConsent;
  optTelemetry.checked = next.telemetryOptIn;
  syncOptions();
}
optCamera.onchange = optTelemetry.onchange = syncOptions;
btnBack.onclick = () => void window.zenShell.back();
btnForward.onclick = () => void window.zenShell.forward();
btnReload.onclick = () => void window.zenShell.reload();
btnHome.onclick = () => void window.zenShell.navigate("zen://home");
urlForm.onsubmit = event => {
  event.preventDefault();
  urlInput.blur();
  void window.zenShell.navigate(urlInput.value);
};
window.zenShell.onFocusUrl(() => {
  urlInput.focus();
  urlInput.select();
});
window.zenShell.onTabState(state => {
  if (document.activeElement !== urlInput) urlInput.value = state.url;
  btnBack.disabled = !state.canGoBack;
  btnForward.disabled = !state.canGoForward;
  const strip = el<HTMLDivElement>("tab-strip");
  const add = el<HTMLButtonElement>("btn-new-tab");
  strip.querySelectorAll(".tab-chip").forEach(tab => tab.remove());
  for (const tab of state.tabs) {
    const chip = document.createElement("div");
    chip.className = "tab-chip";
    chip.setAttribute("role", "tab");
    chip.setAttribute("aria-selected", String(tab.active));
    chip.setAttribute("aria-label", `${tab.title}${tab.active ? ", current tab" : ""}`);
    chip.tabIndex = tab.active ? 0 : -1;
    const title = document.createElement("span");
    title.className = "tab-title";
    title.textContent = tab.title || "Google";
    const close = document.createElement("button");
    close.className = "tab-close";
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", `Close ${tab.title || "Google"} tab`);
    close.onclick = event => { event.stopPropagation(); void window.zenShell.closeTab(tab.id); };
    chip.onclick = () => void window.zenShell.activateTab(tab.id);
    chip.onkeydown = event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); void window.zenShell.activateTab(tab.id); }
    };
    chip.append(title, close);
    strip.insertBefore(chip, add);
  }
});
el<HTMLButtonElement>("btn-new-tab").onclick = () => void window.zenShell.newTab();
btnTheme.onclick = () => void window.zenShell.updateGlassSettings({ theme: currentTheme === "dark" ? "light" : "dark" });
window.zenShell.onGlassChanged(settings => applyThemeToChrome(settings.theme));
btnDrawer.onclick = () => void window.zenShell.toggleDrawer();
btnColors.onclick = () => void window.zenShell.openSiteColorControls();
window.zenShell.onDrawerChanged(open => {
  btnDrawer.setAttribute("aria-expanded", String(open));
  syncPreview();
  if (!open) btnDrawer.focus();
});
let guideTimer = 0;
window.zenShell.onMeditationChanged(session => {
  clearInterval(guideTimer);
  const label = el("drawer-label");
  const tick = () => {
    const { cue, seconds } = rhythm(session);
    label.textContent = cue + " · " + seconds;
  };
  if (session.start) {
    tick();
    guideTimer = window.setInterval(tick, 250);
  } else label.textContent = "Companion";
});

btnPause.onclick = () => {
  if (running) stopCameraSensing();
  else void openModal(true);
};
el("stop-preview").onclick = () => {
  stopCameraSensing();
  syncOptions();
};
el("retry-camera").onclick = () => {
  if (optCamera.checked) void save(true, true);
};
btnPrivacy.onclick = () => void openModal(true);
btnCloseModal.onclick = () => void openModal(false);

async function save(camera: boolean, retry = false) {
  const diagnosticsChanged = consent.telemetryOptIn !== optTelemetry.checked;
  const restart = camera && (retry || !running || diagnosticsChanged || ratesOnly !== optRatesOnly.checked);
  ratesOnly = optRatesOnly.checked;
  if (!camera || restart) stopCameraSensing();
  const beforeSave = generation;
  const saved = await window.zenShell.updateConsent({
    cameraConsent: camera,
    localJournalConsent: optJournal.checked,
    telemetryOptIn: camera && optTelemetry.checked,
    autoResumeOnLaunch: false,
  });
  syncFormFromConsent(saved);
  await openModal(false);
  if (restart && beforeSave === generation) void startCameraSensing();
  else if (!running) showState(camera ? "paused" : "off");
}
btnSaveConsent.onclick = () => void save(optCamera.checked);
btnManualOnly.onclick = () => void save(false);
btnRevoke.onclick = async () => {
  stopCameraSensing();
  const next = await window.zenShell.revokeConsent();
  syncFormFromConsent(next);
  await window.zenShell.wipeJournal();
  await refreshJournalView();
  showState("off");
};
window.zenShell.onSensingCommand(cmd => {
  if (cmd.action === "pause") stopCameraSensing();
  if (cmd.action === "open-consent") void openModal(true);
});
async function bootstrap() {
  applyThemeToChrome((await window.zenShell.getGlassSettings()).theme);
  syncFormFromConsent(await window.zenShell.getConsent());
  showState(consent.cameraConsent ? "paused" : "off");
}
void bootstrap();
