import { ipcRenderer, webFrame } from "electron";
import { setPageSurfaces } from "./page-surfaces";

// Isolated preload for untrusted web tabs.
// Never exposes SmartSpectra, camera streams, or .env secrets.
let highlightedEl: HTMLElement | null = null;
let previousOutline = "";
let suggestionIdx = 0;
let lastPointerSentMs = 0;

ipcRenderer.on("tab:surfaces", (_, options) => setPageSurfaces(options));

// Request the page treatment as early as possible without blocking navigation.
void ipcRenderer.invoke("tab:early-css", location.href).then((early: { css?: string; revision?: number; behind?: boolean }) => {
  if (!early?.css) return;
  const key = webFrame.insertCSS(early.css, { cssOrigin: early.behind ? "user" : "author" });
  ipcRenderer.send("tab:early-css-key", { key, revision: early.revision });
}).catch(() => {
  // The page remains usable if early styling is unavailable.
});

function clearHighlight(): void {
  if (highlightedEl) {
    highlightedEl.style.outline = previousOutline;
    highlightedEl = null;
    previousOutline = "";
  }
}

function findVisibleInteractiveElements(): HTMLElement[] {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      'button, a[href], input[type="submit"], [role="button"]',
    ),
  );
  return candidates.filter((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 16) return false;
    if (rect.bottom < 0 || rect.top > window.innerHeight) return false;
    if (rect.right < 0 || rect.left > window.innerWidth) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  });
}

function detectPageBrightness(): "light" | "dark" {
  try {
    const bg = window.getComputedStyle(document.body || document.documentElement).backgroundColor;
    const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!match) return "light";
    const alpha = match[4] !== undefined ? Number(match[4]) : 1;
    if (alpha < 0.1) return "dark";
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.5 ? "light" : "dark";
  } catch {
    return "light";
  }
}

window.addEventListener("DOMContentLoaded", () => {
  ipcRenderer.send("tab:theme-detected", detectPageBrightness());
});

// Forward throttled cursor coordinates so the full-screen background companion
// tracks the user's pointer smoothly through the translucent webpage.
window.addEventListener(
  "pointermove",
  (ev) => {
    const now = performance.now();
    if (now - lastPointerSentMs < 33) return;
    lastPointerSentMs = now;
    ipcRenderer.send("tab:pointer-move", { x: ev.clientX, y: ev.clientY });
  },
  { passive: true },
);

ipcRenderer.on("tab:find-suggested-target", () => {
  clearHighlight();
  const candidates = findVisibleInteractiveElements();
  if (candidates.length === 0) {
    ipcRenderer.send("tab:suggested-target-rect", null);
    return;
  }
  const el = candidates[suggestionIdx % candidates.length];
  suggestionIdx++;
  const rect = el.getBoundingClientRect();
  previousOutline = el.style.outline;
  el.style.outline = "2px solid rgba(125, 211, 252, 0.9)";
  highlightedEl = el;

  const label =
    (el.innerText || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 48) || "element";

  ipcRenderer.send("tab:suggested-target-rect", {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    label,
  });
});

ipcRenderer.on("tab:clear-suggested-target", () => {
  clearHighlight();
  ipcRenderer.send("tab:suggested-target-rect", null);
});
