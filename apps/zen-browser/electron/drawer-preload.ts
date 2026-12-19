import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("zenDrawer", {
  onCapturing: (cb: (active: boolean) => void) => void ipcRenderer.on("spectra:capturing", (_, active) => cb(active)),
  onGuidance: (cb: (hint: string) => void) =>
    void ipcRenderer.on("spectra:guidance", (_, hint) => cb(hint)),
  onPreview: (cb: (pixels: Uint8ClampedArray | null) => void) =>
    void ipcRenderer.on("camera:preview", (_, pixels) => cb(pixels)),
  onMeditationChanged: (cb: (state: unknown) => void) => void ipcRenderer.on("meditation:changed", (_, state) => cb(state)),
  closeDrawer: () => ipcRenderer.invoke("drawer:set-open", false),
  suggestButtonOnPage: () => ipcRenderer.invoke("tab:suggest-button"),
  clearPageSuggestion: () => ipcRenderer.invoke("tab:clear-suggestion"),
  setMeditationActive: (active: boolean, pace: string) => ipcRenderer.invoke("meditation:set-active", active, pace),
  openConsent: () => ipcRenderer.invoke("shell:open-consent"),
  onDrawerChanged: (cb: (open: boolean) => void) => void ipcRenderer.on("drawer:changed", (_, open) => cb(open)),
  setFigure: (figure: string) => ipcRenderer.invoke("companion:set-figure", figure),
  setManualFeeling: (pad: { pleasure: number; arousal: number; dominance: number } | null) =>
    ipcRenderer.invoke("companion:set-manual-feeling", pad),
  getGlassSettings: () => ipcRenderer.invoke("glass:get"),
  updateGlassSettings: (patch: { theme?: string; mode?: string; opacity?: number; blurPx?: number; zoom?: number; still?: boolean; follow?: boolean; showEyes?: boolean; showMouth?: boolean; hueShift?: number; pearlColors?: [string, string, string] }) =>
    ipcRenderer.invoke("glass:update", patch),
  getSiteColor: () => ipcRenderer.invoke("site-color:get"),
  updateSiteColor: (patch: { enabled?: boolean; hue?: number; saturation?: number; brightness?: number; contrast?: number }) =>
    ipcRenderer.invoke("site-color:update", patch),
  onActiveSiteColor: (cb: (state: { origin: string; settings: { enabled: boolean; hue: number; saturation: number; brightness: number; contrast: number } }) => void) => {
    const handler = (_: unknown, payload: { origin: string; settings: { enabled: boolean; hue: number; saturation: number; brightness: number; contrast: number } }) => cb(payload);
    ipcRenderer.on("site-color:active", handler);
    return () => ipcRenderer.removeListener("site-color:active", handler);
  },
  onOpenSiteColor: (cb: () => void) => {
    ipcRenderer.on("site-color:open", () => cb());
  },
  saveJournalSession: (entry: {
    durationSec: number;
    kind: "meditation" | "cowork";
    endingFeeling: string;
    avgPulseBpm: number | null;
    avgBreathingBpm: number | null;
    avgHrvRmssdMs: number | null;
  }) => ipcRenderer.invoke("journal:append", entry),

  onReset: (cb: (hint: string) => void) => void ipcRenderer.on("spectra:reset", (_, hint) => cb(hint)),
  onDecodedMetrics: (cb: (payload: { metrics: unknown; timestampUs: number }) => void) => {
    const handler = (_: unknown, payload: { metrics: unknown; timestampUs: number }) => cb(payload);
    ipcRenderer.on("spectra:metrics", handler);
    return () => ipcRenderer.removeListener("spectra:metrics", handler);
  },
  onGazeTarget: (cb: (target: { x: number; y: number; label: string } | null) => void) => {
    const handler = (_: unknown, target: { x: number; y: number; label: string } | null) => cb(target);
    ipcRenderer.on("companion:gaze-target", handler);
    return () => ipcRenderer.removeListener("companion:gaze-target", handler);
  },
  onGlassChanged: (cb: (settings: { theme: string; mode: string; opacity: number; blurPx: number; zoom: number }) => void) => {
    const handler = (_: unknown, settings: { theme: string; mode: string; opacity: number; blurPx: number; zoom: number }) => cb(settings);
    ipcRenderer.on("glass:changed", handler);
    return () => ipcRenderer.removeListener("glass:changed", handler);
  },
});
