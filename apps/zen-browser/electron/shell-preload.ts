import { contextBridge, ipcRenderer } from "electron";

// Expose @smartspectra/node-sdk's MessagePort bridge ONLY on the trusted shell view.
require("@smartspectra/node-sdk/preload");

contextBridge.exposeInMainWorld("zenShell", {
  preview: (pixels: Uint8ClampedArray | null) => ipcRenderer.send("camera:preview", pixels),
  onMeditationChanged: (cb: (state: unknown) => void) => void ipcRenderer.on("meditation:changed", (_, state) => cb(state)),
  onFocusUrl: (cb: () => void) => void ipcRenderer.on("shell:focus-url", () => cb()),
  // Navigation controls for the active web tab.
  navigate: (url: string) => ipcRenderer.invoke("tab:navigate", url),
  back: () => ipcRenderer.invoke("tab:back"),
  forward: () => ipcRenderer.invoke("tab:forward"),
  reload: () => ipcRenderer.invoke("tab:reload"),
  newTab: () => ipcRenderer.invoke("tab:new"),
  activateTab: (id: number) => ipcRenderer.invoke("tab:activate", id),
  closeTab: (id: number) => ipcRenderer.invoke("tab:close", id),

  // Consent & privacy controls.
  getConsent: () => ipcRenderer.invoke("consent:get"),
  updateConsent: (patch: Record<string, boolean>) => ipcRenderer.invoke("consent:update", patch),
  revokeConsent: () => ipcRenderer.invoke("consent:revoke"),

  // Drawer & glass controls.
  toggleDrawer: () => ipcRenderer.invoke("drawer:toggle"),
  openSiteColorControls: () => ipcRenderer.invoke("site-color:open"),
  getGlassSettings: () => ipcRenderer.invoke("glass:get"),
  updateGlassSettings: (patch: { theme?: string; mode?: string; opacity?: number; blurPx?: number; zoom?: number }) =>
    ipcRenderer.invoke("glass:update", patch),
  setModalOpen: (open: boolean) => ipcRenderer.invoke("shell:set-modal-open", open),

  // Local journal controls.
  listJournal: () => ipcRenderer.invoke("journal:list"),
  wipeJournal: () => ipcRenderer.invoke("journal:wipe"),

  // Main -> Shell event listeners.
  onTabState: (cb: (state: unknown) => void) => {
    const handler = (_: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on("tab:state", handler);
    return () => ipcRenderer.removeListener("tab:state", handler);
  },
  onSensingCommand: (cb: (cmd: { action: "pause" | "open-consent" }) => void) => {
    const handler = (_: unknown, payload: { action: "pause" | "open-consent" }) => cb(payload);
    ipcRenderer.on("sensing:command", handler);
    return () => ipcRenderer.removeListener("sensing:command", handler);
  },
  onDrawerChanged: (cb: (open: boolean) => void) => {
    const handler = (_: unknown, open: boolean) => cb(open);
    ipcRenderer.on("drawer:changed", handler);
    return () => ipcRenderer.removeListener("drawer:changed", handler);
  },
  onGlassChanged: (cb: (settings: { theme: string; mode: string; opacity: number; blurPx: number; zoom: number }) => void) => {
    const handler = (_: unknown, settings: { theme: string; mode: string; opacity: number; blurPx: number; zoom: number }) => cb(settings);
    ipcRenderer.on("glass:changed", handler);
    return () => ipcRenderer.removeListener("glass:changed", handler);
  },
});
