import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import {
  BaseWindow,
  WebContentsView,
  app,
  globalShortcut,
  ipcMain,
  nativeTheme,
  powerMonitor,
  session,
} from "electron";
import { ConsentStore } from "./consent-store";
import {
  DEFAULT_GLASS_SETTINGS,
  buildTabGlassCss,
  type BrowserTheme,
  type GlassMode,
  type GlassSettings,
  type SiteColorSettings,
} from "./glass-css";
import { SiteColorStore } from "./site-color-store";
import { JournalStore } from "./journal-store";
import { ProcessingStatus, ValidationCode } from "@smartspectra/node-sdk";
import { SmartSpectraService } from "./smartspectra-service";

// Load .env from workspace root.
dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const CHROME_BAR_HEIGHT = 96;
const DRAWER_WIDTH = 368;
const HOME_URL = "https://www.google.com/";

let mainWindow: BaseWindow | null = null;
let companionView: WebContentsView | null = null;
let tabView: WebContentsView | null = null;
const tabs: Array<{ id: number; view: WebContentsView }> = [];
let activeTabId = 0;
let nextTabId = 1;
let drawerView: WebContentsView | null = null;
let chromeView: WebContentsView | null = null;

let drawerOpen = false;
let modalOpen = false;
let meditationStart = 0;
let pace = "gentle";

let glassSettings: GlassSettings = { ...DEFAULT_GLASS_SETTINGS };
let appearanceFile = "";
let siteColorStore: SiteColorStore;
let detectedTabTheme: "light" | "dark" = "light";
let insertedGlassCssKey: string | null = null;
const earlyGlassCssKeys = new Map<number, string>();
const activeGlassCssKeys = new Map<number, string>();
const tabGlassCssText = new Map<number, string>();
const pendingEarlyCssText = new Map<number, string>();
const tabThemes = new Map<number, "light" | "dark">();
let appearanceRevision = 0;

let consentStore: ConsentStore;
let journalStore: JournalStore;
let spectraService: SmartSpectraService;

function rendererUrl(htmlName: string): string {
  return pathToFileURL(path.join(__dirname, "../dist-renderer", htmlName)).toString();
}

function sendPreviousRhythm() {
  if (!companionView || companionView.webContents.isDestroyed()) return;
  const points = consentStore.get().localJournalConsent ? journalStore.previousRhythm() : [];
  companionView.webContents.send("journal:rhythm", points);
}

function layoutViews(): void {
  if (!mainWindow || !chromeView || !tabView || !companionView || !drawerView) return;
  const [winW, winH] = mainWindow.getContentSize();
  const bodyHeight = Math.max(0, winH - CHROME_BAR_HEIGHT);

  const panelWidth = drawerOpen ? Math.min(DRAWER_WIDTH, Math.round(winW * 0.38)) : 0;
  const atHome = false;
  const originalPage = glassSettings.mode === "off";
  const docked = originalPage && drawerOpen;
  const dockHeight = docked ? Math.min(180, Math.round(bodyHeight * 0.25)) : 0;
  const paused = modalOpen || (originalPage && !docked);
  for (const tab of tabs) tab.view.setVisible(tab.id === activeTabId && !modalOpen);
  drawerView.setVisible(drawerOpen && !modalOpen);
  companionView.webContents.send("companion:scene", { atHome, paused, docked });

  // A single WebGL surface serves home, translucent pages and the side panel.
  companionView.setBounds({
    x: docked ? winW - panelWidth : 0,
    y: CHROME_BAR_HEIGHT,
    width: docked ? panelWidth : winW - panelWidth,
    height: docked ? dockHeight : bodyHeight,
  });

  // Middle layer: transparent frosted-glass website view covering the body.
  tabView.setBounds({
    x: 0,
    y: CHROME_BAR_HEIGHT,
    width: winW - panelWidth,
    height: bodyHeight,
  });

  // Optional right-side Feelings Graph & Meditation drawer.
  if (drawerOpen && !modalOpen) {
    drawerView.setBounds({
      x: winW - panelWidth,
      y: CHROME_BAR_HEIGHT + dockHeight,
      width: panelWidth,
      height: bodyHeight - dockHeight,
    });
  } else {
    drawerView.setBounds({ x: winW, y: winH, width: 0, height: 0 });
  }

  // Top layer: browser chrome bar (expands full-window when consent/self-view modal is open).
  if (modalOpen) {
    chromeView.setBounds({ x: 0, y: 0, width: winW, height: winH });
  } else {
    chromeView.setBounds({ x: 0, y: 0, width: winW, height: CHROME_BAR_HEIGHT });
  }
}

function tabSummaries() {
  return tabs.map(({ id, view }) => ({
    id,
    title: view.webContents.getTitle() || "Google",
    active: id === activeTabId,
  }));
}

function pushTabState(): void {
  if (!tabView || !chromeView) return;
  const wc = tabView.webContents;
  chromeView.webContents.send("tab:state", {
    url: wc.getURL(),
    title: wc.getTitle(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    loading: wc.isLoading(),
    tabs: tabSummaries(),
    activeTabId,
  });
  let origin = "";
  try { origin = new URL(wc.getURL()).origin; } catch { /* local or empty URL */ }
  drawerView?.webContents.send("site-color:active", { origin, settings: siteColorStore?.get(origin) });
}

function broadcast(channel: string, payload: unknown): void {
  for (const view of [chromeView, companionView, drawerView]) {
    try {
      view?.webContents.send(channel, payload);
    } catch {
      // Ignore disposed view.
    }
  }
}

let glassRevision = 0;
async function applyTabGlassCss(): Promise<void> {
  const revision = ++glassRevision;
  if (!tabView) return;
  const wc = tabView.webContents;
  const oldKeys = new Set([activeGlassCssKeys.get(wc.id), earlyGlassCssKeys.get(wc.id), insertedGlassCssKey]);

  const origin = (() => { try { return new URL(wc.getURL()).origin; } catch { return ""; } })();
  const colors = siteColorStore.get(origin);
  const css = buildTabGlassCss(glassSettings, detectedTabTheme, colors);
  // Send even when the stylesheet is unchanged (e.g. a site color adjustment).
  wc.send("tab:surfaces", glassSettings.mode === "behind" ? { opacity: glassSettings.opacity, colors } : null);
  const existingKey = activeGlassCssKeys.get(wc.id) ?? earlyGlassCssKeys.get(wc.id);
  if (css && tabGlassCssText.get(wc.id) === css && existingKey) {
    if (wc === tabView?.webContents) insertedGlassCssKey = existingKey;
    return;
  }
  if (!css) {
    activeGlassCssKeys.delete(wc.id);
    earlyGlassCssKeys.delete(wc.id);
    insertedGlassCssKey = null;
    for (const key of oldKeys) if (key) void wc.removeInsertedCSS(key).catch(() => undefined);
    tabGlassCssText.set(wc.id, "");
    return;
  }

  try {
    const key = await wc.insertCSS(css, { cssOrigin: glassSettings.mode === "behind" ? "user" : "author" });
    if (revision === glassRevision) {
      activeGlassCssKeys.set(wc.id, key);
      earlyGlassCssKeys.delete(wc.id);
      tabGlassCssText.set(wc.id, css);
      if (wc === tabView?.webContents) insertedGlassCssKey = key;
      for (const oldKey of oldKeys) {
        if (oldKey && oldKey !== key) void wc.removeInsertedCSS(oldKey).catch(() => undefined);
      }
    } else await wc.removeInsertedCSS(key);
  } catch {
    // Ignore if navigation interrupted insertCSS.
  }
}

function attachTab(view: WebContentsView, id: number): void {
  const wc = view.webContents;
  view.setBackgroundColor("#00000000");
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || modalOpen || !(input.meta || input.control)) return;
    if (input.key.toLowerCase() === "t") {
      event.preventDefault();
      void openNewTab();
    } else if (input.key.toLowerCase() === "w") {
      event.preventDefault();
      void closeTab(id);
    } else if (input.key.toLowerCase() === "l") {
      event.preventDefault();
      chromeView?.webContents.focus();
      chromeView?.webContents.send("shell:focus-url");
    }
  });
  wc.on("dom-ready", () => { if (id === activeTabId) void applyTabGlassCss(); });
  wc.on("did-start-loading", () => { if (id === activeTabId) pushTabState(); });
  wc.on("did-stop-loading", () => {
    if (id !== activeTabId) return;
    pushTabState();
    void applyTabGlassCss();
  });
  wc.on("did-navigate", () => {
    tabGlassCssText.delete(wc.id);
    tabThemes.set(wc.id, "light");
    if (id !== activeTabId) return;
    ++glassRevision;
    detectedTabTheme = "light";
    insertedGlassCssKey = null;
    broadcast("companion:gaze-target", null);
    layoutViews();
    pushTabState();
  });
  wc.on("did-navigate-in-page", () => { if (id === activeTabId) pushTabState(); });
  wc.on("page-title-updated", () => { if (id === activeTabId) pushTabState(); });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void openNewTab(url);
    return { action: "deny" };
  });
}

function openNewTab(url = HOME_URL): void {
  if (!mainWindow) return;
  const view = new WebContentsView({ webPreferences: {
    session: session.fromPartition("persist:web-browsing"),
    preload: path.join(__dirname, "tab-preload.js"),
    contextIsolation: true, sandbox: true, nodeIntegration: false,
  } });
  const id = nextTabId++;
  tabs.push({ id, view });
  // Insert each page above the companion and below the drawer and chrome.
  mainWindow.contentView.addChildView(view, tabs.length);
  attachTab(view, id);
  tabView = view;
  activeTabId = id;
  insertedGlassCssKey = null;
  layoutViews();
  pushTabState();
  void view.webContents.loadURL(url).catch(error => {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "ERR_ABORTED" && !view.webContents.isDestroyed()) {
      console.error("[tab] Navigation failed:", error);
    }
  });
  chromeView?.webContents.focus();
}

function activateTab(id: number): void {
  const selected = tabs.find(tab => tab.id === id);
  if (!selected || id === activeTabId) return;
  ++glassRevision;
  activeTabId = id;
  tabView = selected.view;
  detectedTabTheme = tabThemes.get(selected.view.webContents.id) ?? "light";
  // Keep the page's existing stylesheet attached during tab switches. The
  // apply call below is a no-op when that page already has the current CSS.
  insertedGlassCssKey = activeGlassCssKeys.get(selected.view.webContents.id)
    ?? earlyGlassCssKeys.get(selected.view.webContents.id)
    ?? null;
  layoutViews();
  pushTabState();
  void applyTabGlassCss();
}

async function closeTab(id: number): Promise<void> {
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0) return;
  const [removed] = tabs.splice(index, 1);
  earlyGlassCssKeys.delete(removed.view.webContents.id);
  activeGlassCssKeys.delete(removed.view.webContents.id);
  tabGlassCssText.delete(removed.view.webContents.id);
  pendingEarlyCssText.delete(removed.view.webContents.id);
  tabThemes.delete(removed.view.webContents.id);
  mainWindow?.contentView.removeChildView(removed.view);
  if (!removed.view.webContents.isDestroyed()) removed.view.webContents.close();
  if (!tabs.length) {
    tabView = null;
    await openNewTab();
    return;
  }
  if (id === activeTabId) {
    const next = tabs[Math.min(index, tabs.length - 1)];
    activeTabId = next.id;
    tabView = next.view;
    detectedTabTheme = tabThemes.get(next.view.webContents.id) ?? "light";
    insertedGlassCssKey = activeGlassCssKeys.get(next.view.webContents.id)
      ?? earlyGlassCssKeys.get(next.view.webContents.id)
      ?? null;
    void applyTabGlassCss();
  }
  layoutViews();
  pushTabState();
}

function normalizeUserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "zen://home") {
    return HOME_URL;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

async function pauseSensing(notifyShell = true): Promise<void> {
  await spectraService.forceStop();
  if (notifyShell) {
    chromeView?.webContents.send("sensing:command", { action: "pause" });
  }
}

function createBrowserWindow(): void {
  const win = new BaseWindow({
    width: 1320,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: "#070b14",
    title: "Zen Companion Browser",
  });
  mainWindow = win;

  const webPartition = session.fromPartition("persist:web-browsing");
  webPartition.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const reqUrl = details?.requestingUrl || wc?.getURL() || "";
    const isTrustedLocal = wc === chromeView?.webContents && reqUrl === rendererUrl("chrome.html") &&
      "mediaTypes" in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "video";
    const allowed = permission === "media" && isTrustedLocal && consentStore.hasCameraConsent();
    callback(Boolean(allowed));
  });

  // 1. Full-screen background companion view (bottom layer).
  companionView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "companion-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  companionView.setBackgroundColor("#070b14");

  // 3. Optional right-side interactive Feelings Graph & Meditation drawer.
  drawerView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "drawer-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  drawerView.setBackgroundColor("#00000000");

  // 4. Trusted top browser chrome + Consent/Self-View modal.
  chromeView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "shell-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  chromeView.setBackgroundColor("#00000000");

  // Bottom-to-top Z-order: companionView -> tabView -> drawerView -> chromeView.
  win.contentView.addChildView(companionView);
  win.contentView.addChildView(drawerView);
  win.contentView.addChildView(chromeView);

  modalOpen = false;
  for (const view of [chromeView, companionView, drawerView]) {
    view.webContents.on("will-navigate", event => event.preventDefault());
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  }
  for (const view of [chromeView, companionView, drawerView]) {
    view.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      if ((input.meta || input.control) && input.shift && input.key.toLowerCase() === "p") {
        event.preventDefault();
        void pauseSensing();
        return;
      }
      if (modalOpen) return;
      if (input.key === "F6") {
        event.preventDefault();
        const page = tabView ?? companionView;
        const views = [chromeView, page, ...(drawerOpen ? [drawerView] : [])];
        const step = input.shift ? -1 : 1;
        views[(views.indexOf(view) + step + views.length) % views.length]?.webContents.focus();
      }
      if ((input.meta || input.control) && input.key.toLowerCase() === "l") {
        event.preventDefault();
        chromeView?.webContents.focus();
        chromeView?.webContents.send("shell:focus-url");
      }
    });
  }
  const handleTabShortcut = (event: Electron.Event, input: Electron.Input): void => {
    if (input.type !== "keyDown" || modalOpen) return;
    if ((input.meta || input.control) && input.key.toLowerCase() === "t") {
      event.preventDefault();
      void openNewTab();
    } else if ((input.meta || input.control) && input.key.toLowerCase() === "w") {
      event.preventDefault();
      void closeTab(activeTabId);
    }
  };
  chromeView.webContents.on("before-input-event", handleTabShortcut);
  companionView.webContents.on("did-finish-load", () => {
    layoutViews();
    companionView?.webContents.send("glass:changed", glassSettings);
    sendPreviousRhythm();
  });
  layoutViews();

  spectraService.bindToTrustedShell(chromeView.webContents);

  chromeView.webContents.on("render-process-gone", () => void pauseSensing(false));
  win.on("resize", layoutViews);
  win.on("closed", () => {
    void pauseSensing(false);
    for (const view of [chromeView, drawerView, companionView, ...tabs.map(tab => tab.view)]) {
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
    }
    mainWindow = null;
    companionView = null;
    tabView = null;
    tabs.length = 0;
    drawerView = null;
    chromeView = null;
  });

  void companionView.webContents.loadURL(rendererUrl("companion.html"));
  void drawerView.webContents.loadURL(rendererUrl("drawer.html"));
  void chromeView.webContents.loadURL(rendererUrl("chrome.html"));
  void openNewTab(HOME_URL);

  if (process.argv.includes("--smoke-test")) {
    const errors: string[] = [];
    for (const [name, wc] of [
      ["chrome", chromeView.webContents],
      ["companion", companionView.webContents],
      ["drawer", drawerView.webContents],
      ["tab", tabView!.webContents],
    ] as const) {
      wc.on("console-message", (ev) => {
        if (ev.level === "error") errors.push(`[${name}] ${ev.message}`);
      });
    }
    Promise.all([
      new Promise<void>((res) => chromeView!.webContents.once("did-finish-load", () => res())),
      new Promise<void>((res) => companionView!.webContents.once("did-finish-load", () => res())),
      new Promise<void>((res) => drawerView!.webContents.once("did-finish-load", () => res())),
      new Promise<void>((res) => tabView!.webContents.once("did-finish-load", () => res())),
    ]).then(async () => {
      await new Promise((r) => setTimeout(r, 350));
      const compCheck = await companionView!.webContents.executeJavaScript(`(() => {
        const av = document.querySelector('visi-avatar');
        const avCanvas = av?.shadowRoot?.querySelector('canvas');
        return {
          hasAvatarEl: Boolean(customElements.get('visi-avatar')),
          hasWebGL: Boolean(avCanvas && (avCanvas.getContext('webgl') || avCanvas.width > 0)),
          hasCompanionBridge: Boolean(window.zenCompanion),
          hasSpectraLeak: Boolean(window.__smartspectraBridge),
          fullScreenStage: document.body.clientWidth > 800 && document.body.clientHeight > 500,
        };
      })()`);
      const drawer = drawerView!.webContents;
      drawerOpen = true;
      broadcast("drawer:changed", true);
      if (consentStore.hasCameraConsent() && !modalOpen) {
        await chromeView!.webContents.executeJavaScript(
          "window.zenShell.preview(new Uint8ClampedArray(320 * 180 * 4).fill(255))"
        );
      } else {
        drawer.send("camera:preview", new Uint8ClampedArray(320 * 180 * 4).fill(255));
      }
      const rendered = await drawer.executeJavaScript(`(() => {
        const canvas = document.querySelector("#preview");
        return !canvas.hidden && canvas.getContext("2d").getImageData(0,0,1,1).data[0] === 255;
      })()`);
      drawer.send("camera:preview", null);
      drawerOpen = false;
      broadcast("drawer:changed", false);
      const drawerCheck = await drawerView!.webContents.executeJavaScript(`(() => ({
        setupVisible: document.querySelector("#preview").hidden && !document.querySelector("#setup-camera").hidden,
        hasGraphEl: Boolean(customElements.get('visi-feelings-graph')),
        hasDrawerBridge: Boolean(window.zenDrawer),
        hasSpectraLeak: Boolean(window.__smartspectraBridge),
      }))()`);
      const chromeCheck = await chromeView!.webContents.executeJavaScript(`(() => ({
        hasZenShell: Boolean(window.zenShell),
        hasSmartSpectraBridge: Boolean(window.__smartspectraBridge),
        modalOpenClass: document.getElementById('consent-modal')?.classList.contains('open') ?? false,
      }))()`);
      const tabCheck = await tabView!.webContents.executeJavaScript(`(() => ({
        hasSpectraLeak: Boolean(window.__smartspectraBridge),
        hasShellLeak: Boolean(window.zenShell),
        hasCompanionLeak: Boolean(window.zenCompanion),
        hasDrawerLeak: Boolean(window.zenDrawer),
        transparentBody: getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)',
      }))()`);
      console.log(
        "[electron-smoke] summary:",
        JSON.stringify({
          cameraConsent: consentStore.hasCameraConsent(),
          modalOpen,
          chromeCheck,
          compCheck,
          rendered, drawerCheck,
          tabCheck,
          consoleErrors: errors,
        }),
      );
      const failed =
        errors.length > 0 ||
        !chromeCheck.hasZenShell ||
        !chromeCheck.hasSmartSpectraBridge ||
        chromeCheck.modalOpenClass !== modalOpen ||
        !compCheck.hasAvatarEl ||
        !compCheck.hasCompanionBridge ||
        !compCheck.fullScreenStage ||
        compCheck.hasSpectraLeak ||
        !rendered || !drawerCheck.setupVisible ||
        !drawerCheck.hasGraphEl ||
        !drawerCheck.hasDrawerBridge ||
        drawerCheck.hasSpectraLeak ||
        tabCheck.hasSpectraLeak ||
        tabCheck.hasShellLeak ||
        tabCheck.hasCompanionLeak ||
        tabCheck.hasDrawerLeak ||
        !tabCheck.transparentBody;
      await spectraService.destroyAll();
      app.exit(failed ? 1 : 0);
    });
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle("tab:navigate", async (_ev, rawUrl: string) => {
    if (!tabView) return;
    const target = normalizeUserUrl(String(rawUrl ?? ""));
    await tabView.webContents.loadURL(target);
  });
  ipcMain.handle("tab:back", () => {
    if (tabView?.webContents.navigationHistory.canGoBack()) {
      tabView.webContents.navigationHistory.goBack();
    }
  });
  ipcMain.handle("tab:forward", () => {
    if (tabView?.webContents.navigationHistory.canGoForward()) {
      tabView.webContents.navigationHistory.goForward();
    }
  });
  ipcMain.handle("tab:reload", () => {
    tabView?.webContents.reload();
  });
  ipcMain.handle("tab:new", () => openNewTab());
  ipcMain.handle("tab:activate", (_ev, id: number) => activateTab(Number(id)));
  ipcMain.handle("tab:close", (_ev, id: number) => closeTab(Number(id)));
  ipcMain.on("tab:new-shortcut", () => { void openNewTab(); });

  ipcMain.on("tab:theme-detected", (ev, theme: "light" | "dark") => {
    if (!tabs.some(tab => tab.view.webContents === ev.sender)) return;
    const nextTheme = theme === "dark" ? "dark" : "light";
    tabThemes.set(ev.sender.id, nextTheme);
    if (ev.sender !== tabView?.webContents) return;
    detectedTabTheme = nextTheme;
    if (glassSettings.mode === "adaptive") {
      void applyTabGlassCss();
    }
  });
  ipcMain.handle("tab:early-css", (ev, documentUrl: string) => {
    const isTab = tabs.some(tab => tab.view.webContents === ev.sender);
    if (!isTab) return { css: "", revision: appearanceRevision };
    let origin = "";
    try { origin = new URL(String(documentUrl)).origin; } catch { /* no web origin */ }
    const css = buildTabGlassCss(glassSettings, "light", siteColorStore.get(origin));
    pendingEarlyCssText.set(ev.sender.id, css);
    return { css, revision: appearanceRevision, behind: glassSettings.mode === "behind" };
  });
  ipcMain.on("tab:early-css-key", (ev, payload: { key: string; revision: number }) => {
    const tab = tabs.find(item => item.view.webContents === ev.sender);
    if (!tab || typeof payload?.key !== "string") return;
    const wc = tab.view.webContents;
    if (payload.revision !== appearanceRevision || activeGlassCssKeys.has(wc.id)) {
      void wc.removeInsertedCSS(payload.key).catch(() => undefined);
      return;
    }
    const previous = earlyGlassCssKeys.get(wc.id);
    if (previous) void wc.removeInsertedCSS(previous).catch(() => undefined);
    earlyGlassCssKeys.set(wc.id, payload.key);
    tabGlassCssText.set(wc.id, pendingEarlyCssText.get(wc.id) ?? "");
    pendingEarlyCssText.delete(wc.id);
    if (wc === tabView?.webContents) insertedGlassCssKey = payload.key;
  });

  ipcMain.on("tab:pointer-move", (ev, pos: { x: number; y: number }) => {
    if (ev.sender !== tabView?.webContents) return;
    if (glassSettings.mode === "off" || glassSettings.still || !glassSettings.follow) return;
    companionView?.webContents.send("companion:pointer-move", pos);
  });

  ipcMain.handle("tab:suggest-button", () => {
    tabView?.webContents.send("tab:find-suggested-target");
  });
  ipcMain.handle("tab:clear-suggestion", () => {
    tabView?.webContents.send("tab:clear-suggested-target");
  });
  ipcMain.on("tab:suggested-target-rect", (ev, rect: { x: number; y: number; label: string } | null) => {
    if (ev.sender !== tabView?.webContents) return;
    if (!rect) {
      broadcast("companion:gaze-target", null);
      return;
    }
    if (glassSettings.mode === "off" && companionView) {
      const dock = companionView.getBounds();
      rect = { ...rect, x: rect.x - dock.x, y: rect.y };
    }
    broadcast("companion:gaze-target", rect);
  });

  ipcMain.handle("consent:get", () => {
    const stored = consentStore.get();
    if (process.argv.includes("--smoke-test")) stored.autoResumeOnLaunch = false;
    return stored;
  });
  ipcMain.handle("consent:update", async (ev, patch: Record<string, boolean>) => {
    if (ev.sender !== chromeView?.webContents) throw new Error("Untrusted consent request");
    const next = consentStore.update(patch);
    if (!next.localJournalConsent) journalStore.finishRhythm(false);
    sendPreviousRhythm();
    if (!next.cameraConsent) {
      await pauseSensing(true);
    }
    return next;
  });
  ipcMain.handle("consent:revoke", async (ev) => {
    if (ev.sender !== chromeView?.webContents) throw new Error("Untrusted consent request");
    const next = consentStore.revokeAll();
    journalStore.finishRhythm(false);
    sendPreviousRhythm();
    await pauseSensing(true);
    return next;
  });

  ipcMain.handle("shell:set-modal-open", (_ev, open: boolean) => {
    modalOpen = Boolean(open);
    chromeView?.webContents.focus();
    layoutViews();
  });
  ipcMain.handle("shell:open-consent", () => {
    modalOpen = true;
    chromeView?.webContents.focus();
    layoutViews();
    chromeView?.webContents.send("sensing:command", { action: "open-consent" });
  });

  ipcMain.handle("drawer:toggle", () => {
    drawerOpen = !drawerOpen;
    layoutViews();
    broadcast("drawer:changed", drawerOpen);
    (drawerOpen ? drawerView : chromeView)?.webContents.focus();
    return drawerOpen;
  });
  ipcMain.handle("drawer:set-open", (_ev, open: boolean) => {
    drawerOpen = Boolean(open);
    layoutViews();
    broadcast("drawer:changed", drawerOpen);
    (drawerOpen ? drawerView : chromeView)?.webContents.focus();
    return drawerOpen;
  });
  ipcMain.on("camera:preview", (event, pixels: unknown) => {
    if (event.sender !== chromeView?.webContents || !drawerView) return;
    if (pixels !== null && (!drawerOpen || modalOpen || !consentStore.hasCameraConsent()
      || !(pixels instanceof Uint8ClampedArray) || pixels.length !== 320 * 180 * 4)) return;
    drawerView.webContents.send("camera:preview", pixels);
  });

  ipcMain.handle("site-color:open", (ev) => {
    if (ev.sender !== chromeView?.webContents) throw new Error("Untrusted site color request");
    drawerOpen = true;
    layoutViews();
    broadcast("drawer:changed", true);
    drawerView?.webContents.send("site-color:open");
    drawerView?.webContents.focus();
  });

  ipcMain.handle("glass:get", () => ({ ...glassSettings }));
  ipcMain.handle("glass:update", async (_ev, patch: Partial<GlassSettings>) => {
    appearanceRevision++;
    const theme: BrowserTheme =
      patch.theme === "dark" || patch.theme === "light" ? patch.theme : glassSettings.theme;
    const mode: GlassMode =
      patch.mode === "frosted" || patch.mode === "adaptive" || patch.mode === "behind" || patch.mode === "off"
        ? patch.mode
        : glassSettings.mode;
    const opacity =
      typeof patch.opacity === "number" && Number.isFinite(patch.opacity)
        ? Math.min(0.9, Math.max(0.2, patch.opacity))
        : glassSettings.opacity;
    const blurPx =
      typeof patch.blurPx === "number" && Number.isFinite(patch.blurPx)
        ? Math.min(24, Math.max(0, patch.blurPx))
        : glassSettings.blurPx;
    const zoom =
      typeof patch.zoom === "number" && Number.isFinite(patch.zoom)
        ? Math.min(2.6, Math.max(1.0, patch.zoom))
        : glassSettings.zoom;
    const hueShift = typeof patch.hueShift === "number" && Number.isFinite(patch.hueShift)
      ? Math.min(360, Math.max(0, patch.hueShift)) : glassSettings.hueShift ?? 0;
    const pearlColors = Array.isArray(patch.pearlColors) && patch.pearlColors.length === 3
      ? patch.pearlColors.map(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : "") as [string, string, string]
      : glassSettings.pearlColors ?? ["", "", ""];

    const updatePage = theme !== glassSettings.theme || mode !== glassSettings.mode || opacity !== glassSettings.opacity;
    glassSettings = {
      ...glassSettings, theme, mode, opacity, blurPx, zoom, hueShift, pearlColors,
      still: typeof patch.still === "boolean" ? patch.still : glassSettings.still,
      follow: typeof patch.follow === "boolean" ? patch.follow : glassSettings.follow,
      showEyes: typeof patch.showEyes === "boolean" ? patch.showEyes : glassSettings.showEyes,
      showMouth: typeof patch.showMouth === "boolean" ? patch.showMouth : glassSettings.showMouth,
    };
    if (appearanceFile) fs.writeFileSync(appearanceFile, JSON.stringify(glassSettings, null, 2), { encoding: "utf8", mode: 0o600 });
    if (patch.mode) layoutViews();
    nativeTheme.themeSource = theme;
    companionView?.setBackgroundColor(theme === "light" ? "#eef4ff" : "#070b14");

    if (updatePage) await applyTabGlassCss();
    broadcast("glass:changed", glassSettings);
    return { ...glassSettings };
  });

  ipcMain.handle("site-color:get", (ev) => {
    if (ev.sender !== drawerView?.webContents) throw new Error("Untrusted site color request");
    let origin = "";
    try { origin = new URL(tabView?.webContents.getURL() || "").origin; } catch { /* no web origin */ }
    return { origin, settings: siteColorStore.get(origin) };
  });
  ipcMain.handle("site-color:update", async (ev, patch: Partial<SiteColorSettings>) => {
    if (ev.sender !== drawerView?.webContents) throw new Error("Untrusted site color request");
    let origin = "";
    try { origin = new URL(tabView?.webContents.getURL() || "").origin; } catch { /* no web origin */ }
    const settings = siteColorStore.update(origin, patch);
    appearanceRevision++;
    await applyTabGlassCss();
    return { origin, settings };
  });

  ipcMain.handle("meditation:set-active", (_ev, active: boolean, nextPace?: string) => {
    if (!meditationStart && nextPace && ["gentle", "even", "hold"].includes(nextPace)) pace = nextPace;
    meditationStart = active ? meditationStart || Date.now() : 0;
    broadcast("meditation:changed", { start: meditationStart, pace });
  });
  ipcMain.handle("companion:set-figure", (_ev, figure: string) => {
    companionView?.webContents.send("companion:figure-changed", figure);
  });
  ipcMain.handle("companion:set-manual-feeling", (_ev, pad) => {
    companionView?.webContents.send("companion:manual-feeling", pad);
  });

  ipcMain.handle("journal:list", () => {
    if (!consentStore.get().localJournalConsent) return [];
    return journalStore.list();
  });
  ipcMain.handle("journal:append", (event, entry) => {
    if (event.sender !== drawerView?.webContents) return null;
    return journalStore.append(entry, consentStore.get().localJournalConsent);
  });
  ipcMain.handle("journal:wipe", (ev) => {
    if (ev.sender !== chromeView?.webContents) return;
    journalStore.wipe();
    sendPreviousRhythm();
    return true;
  });
}

app.whenReady().then(() => {
  const userData = app.getPath("userData");
  consentStore = new ConsentStore(userData);
  journalStore = new JournalStore(userData);
  siteColorStore = new SiteColorStore(userData);
  appearanceFile = path.join(userData, "appearance.json");
  try {
    const saved = JSON.parse(fs.readFileSync(appearanceFile, "utf8")) as Partial<GlassSettings>;
    glassSettings = {
      ...DEFAULT_GLASS_SETTINGS,
      theme: saved.theme === "light" ? "light" : "dark",
      mode: ["behind", "off", "adaptive", "frosted"].includes(saved.mode || "") ? saved.mode as GlassMode : DEFAULT_GLASS_SETTINGS.mode,
      opacity: typeof saved.opacity === "number" && Number.isFinite(saved.opacity) ? Math.min(0.9, Math.max(0.2, saved.opacity)) : DEFAULT_GLASS_SETTINGS.opacity,
      blurPx: typeof saved.blurPx === "number" && Number.isFinite(saved.blurPx) ? Math.min(24, Math.max(0, saved.blurPx)) : DEFAULT_GLASS_SETTINGS.blurPx,
      zoom: typeof saved.zoom === "number" && Number.isFinite(saved.zoom) ? Math.min(2.6, Math.max(1, saved.zoom)) : DEFAULT_GLASS_SETTINGS.zoom,
      still: saved.still === true,
      follow: saved.follow !== false,
      showEyes: saved.showEyes !== false,
      showMouth: saved.showMouth !== false,
      hueShift: typeof saved.hueShift === "number" && Number.isFinite(saved.hueShift) ? Math.min(360, Math.max(0, saved.hueShift)) : 0,
      pearlColors: Array.isArray(saved.pearlColors) && saved.pearlColors.length === 3
        ? saved.pearlColors.map(color => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : "") as [string, string, string]
        : ["", "", ""],
    };
  } catch {
    glassSettings = { ...DEFAULT_GLASS_SETTINGS };
  }
  spectraService = new SmartSpectraService(
    process.env.PRESAGE_API_KEY?.trim() || process.env.SMARTSPECTRA_API_KEY?.trim() || "",
    consentStore,
    {
      onStatus: (status) => {
        const capturing = status === ProcessingStatus.kStarting || status === ProcessingStatus.kRunning;
        companionView?.webContents.send("spectra:capturing", capturing);
        drawerView?.webContents.send("spectra:capturing", capturing);
        if (status === ProcessingStatus.kIdle || status === ProcessingStatus.kError) {
          journalStore.finishRhythm(consentStore.get().localJournalConsent);
          broadcast("spectra:reset", "Camera off");
          sendPreviousRhythm();
        }
      },
      onValidation: (code, _ts, hint) => {
        const chestHidden = code === ValidationCode.kChestNotVisible;
        if (code !== ValidationCode.kOk && !chestHidden) broadcast("spectra:reset", hint || "Center your face in the frame");
        drawerView?.webContents.send("spectra:guidance", code === ValidationCode.kOk ? "" : hint);
      },
      onDecodedMetrics: (metrics, timestampUs) => {
        if (consentStore.get().localJournalConsent) journalStore.record(metrics, Date.now());
        [companionView, drawerView].forEach(view => view?.webContents.send("spectra:metrics", { metrics, timestampUs }));
      },
      onError: (code, message, retryable) =>
        broadcast("spectra:error", { code, message, retryable }),
    },
  );

  registerIpcHandlers();
  nativeTheme.themeSource = glassSettings.theme;
  createBrowserWindow();

  globalShortcut.register("CommandOrControl+Shift+P", () => {
    void pauseSensing(true);
  });

  powerMonitor.on("suspend", () => {
    void pauseSensing(true);
  });
  powerMonitor.on("lock-screen", () => {
    void pauseSensing(true);
  });
});

let quittingCleanly = false;

app.on("before-quit", (event) => {
  if (quittingCleanly) return;
  event.preventDefault();
  quittingCleanly = true;
  globalShortcut.unregisterAll();
  void spectraService
    ?.destroyAll()
    .catch(() => undefined)
    .finally(() => {
      app.exit(0);
    });
});

app.on("window-all-closed", () => {
  app.quit();
});
