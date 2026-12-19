import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("zenCompanion", {
  onMeditationChanged: (cb: (state: unknown) => void) => void ipcRenderer.on("meditation:changed", (_, state) => cb(state)),
  onPreviousRhythm: (cb: (points: unknown) => void) => void ipcRenderer.on("journal:rhythm", (_, points) => cb(points)),
  onCapturing: (cb: (active: boolean) => void) => void ipcRenderer.on("spectra:capturing", (_, active) => cb(active)),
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
  onPointerMove: (cb: (pos: { x: number; y: number }) => void) => {
    const handler = (_: unknown, pos: { x: number; y: number }) => cb(pos);
    ipcRenderer.on("companion:pointer-move", handler);
    return () => ipcRenderer.removeListener("companion:pointer-move", handler);
  },
  onGlassChanged: (cb: (settings: { theme: string; mode: string; opacity: number; blurPx: number; zoom: number }) => void) => {
    const handler = (_: unknown, settings: { theme: string; mode: string; opacity: number; blurPx: number; zoom: number }) => cb(settings);
    ipcRenderer.on("glass:changed", handler);
    return () => ipcRenderer.removeListener("glass:changed", handler);
  },
  onResetHome: (cb: () => void) => void ipcRenderer.on("companion:reset-home", () => cb()),
  onScene: (cb: (scene: unknown) => void) => void ipcRenderer.on("companion:scene", (_, scene) => cb(scene)),
  openConsent: () => ipcRenderer.invoke("shell:open-consent"),
  toggleDrawer: () => ipcRenderer.invoke("drawer:toggle"),
  setMeditationActive: (active: boolean, pace: string) => ipcRenderer.invoke("meditation:set-active", active, pace),
  onFigureChanged: (cb: (figure: string) => void) => {
    const handler = (_: unknown, figure: string) => cb(figure);
    ipcRenderer.on("companion:figure-changed", handler);
    return () => ipcRenderer.removeListener("companion:figure-changed", handler);
  },
  onManualFeeling: (cb: (pad: { pleasure: number; arousal: number; dominance: number } | null) => void) => {
    const handler = (_: unknown, pad: { pleasure: number; arousal: number; dominance: number } | null) => cb(pad);
    ipcRenderer.on("companion:manual-feeling", handler);
    return () => ipcRenderer.removeListener("companion:manual-feeling", handler);
  },
});
