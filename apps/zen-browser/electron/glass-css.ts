export type GlassMode = "frosted" | "adaptive" | "behind" | "off";
export type BrowserTheme = "dark" | "light";

export interface GlassSettings {
  theme: BrowserTheme;
  mode: GlassMode;
  /** Frosted tint opacity on the webpage (0.20 to 0.90). */
  opacity: number;
  /** Backdrop blur applied to the full-screen companion behind the page (0 to 24 px). */
  blurPx: number;
  /** Zoom scale applied to the full-screen companion visual (1.0 to 2.6). */
  zoom: number;
  still?: boolean;
  follow?: boolean;
  showEyes?: boolean;
  showMouth?: boolean;
  hueShift?: number;
  pearlColors?: [string, string, string];
}

export const DEFAULT_GLASS_SETTINGS: GlassSettings = {
  theme: "dark",
  mode: "behind",
  opacity: 0.82,
  blurPx: 4,
  zoom: 1,
  still: false,
  follow: true,
  showEyes: true,
  showMouth: true,
  hueShift: 0,
  pearlColors: ["", "", ""],
};

export interface SiteColorSettings {
  enabled: boolean;
  hue: number;
  saturation: number;
  brightness: number;
  contrast: number;
}

export const DEFAULT_SITE_COLOR: SiteColorSettings = {
  enabled: false, hue: 0, saturation: 100, brightness: 100, contrast: 100,
};

/**
 * Generates CSP-bypassing CSS injected into `tabView` via `webContents.insertCSS`
 * so any website becomes translucent frosted glass over the full-screen companion,
 * while preserving text contrast and readability in both dark and light themes.
 */
export function buildTabGlassCss(
  settings: GlassSettings,
  detectedTheme: "light" | "dark" = "light",
  siteColor: SiteColorSettings = DEFAULT_SITE_COLOR,
): string {
  const filter = siteColor.enabled
    ? `html { filter: hue-rotate(${siteColor.hue}deg) saturate(${siteColor.saturation}%) brightness(${siteColor.brightness}%) contrast(${siteColor.contrast}%) !important; }`
    : "";
  if (settings.mode === "off") return filter;

  if (settings.mode === "behind") {
    const alpha = Math.min(0.96, Math.max(0.7, settings.opacity));
    const background = detectedTheme === "light" ? "248, 250, 252" : "7, 11, 20";
    // Use the page's own measured colors. Only the paint layers change,
    // never the opacity or filter of a container and all its children.
    return `
      html[data-zen-page] {
        background-color: rgba(${background}, ${alpha.toFixed(2)}) !important;
        background-color: attr(data-zen-page type(<color>)) !important;
      }
      html[data-zen-page] body {
        background-color: transparent !important;
      }
      html[data-zen-page] [data-zen-surface] {
        background-color: attr(data-zen-surface type(<color>)) !important;
      }
      html[data-zen-page] [data-zen-rounded] {
        border-radius: 14px !important;
      }
    `;
  }

  const alpha = Math.min(0.9, Math.max(0.2, settings.opacity));
  const cardAlpha = Math.min(0.68, Math.max(0.18, alpha * 0.56));

  const useLightGlass =
    settings.mode === "adaptive" ? detectedTheme === "light" : settings.theme === "light";

  if (useLightGlass) {
    return `
      html {
        background: rgba(248, 250, 252, ${alpha.toFixed(2)}) !important;
        background-image: none !important;
        color: #0f172a !important;
        color-scheme: light !important;
      }
      body {
        background: transparent !important;
        background-color: transparent !important;
        background-image: none !important;
        color: #0f172a !important;
        min-height: 100vh !important;
      }
      body :is(div, section, nav, header, footer, aside, ul, ol, dl, table, tbody, thead, tr, td, th, form, fieldset) {
        background-color: transparent !important;
        background-image: none !important;
      }
      body :is(main, article, pre, blockquote, [role="dialog"]) {
        background-color: rgba(255, 255, 255, ${cardAlpha.toFixed(2)}) !important;
      }
      body :is(p, span, li, dt, dd, td, th, label, h1, h2, h3, h4, h5, h6, strong, em, b, i, small, code, pre, div) {
        color: #0f172a !important;
      }
      body a, body a * {
        color: #0369a1 !important;
      }
      body :is(button, input, textarea, select, [role="button"]) {
        background-color: rgba(255, 255, 255, 0.68) !important;
        color: #0f172a !important;
        border-color: rgba(15, 23, 42, 0.2) !important;
      }
    ${filter}
    `;
  }

  return `
    html {
      background: rgba(7, 11, 20, ${alpha.toFixed(2)}) !important;
      background-image: none !important;
      color: #e2e8f0 !important;
      color-scheme: dark !important;
    }
    body {
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      color: #e2e8f0 !important;
      min-height: 100vh !important;
    }
    body :is(div, section, nav, header, footer, aside, ul, ol, dl, table, tbody, thead, tr, td, th, form, fieldset) {
      background-color: transparent !important;
      background-image: none !important;
    }
    body :is(main, article, pre, blockquote, [role="dialog"]) {
      background-color: rgba(15, 23, 42, ${cardAlpha.toFixed(2)}) !important;
    }
    body :is(p, span, li, dt, dd, td, th, label, h1, h2, h3, h4, h5, h6, strong, em, b, i, small, code, pre, div) {
      color: #e2e8f0 !important;
    }
    body a, body a * {
      color: #7dd3fc !important;
    }
    body :is(button, input, textarea, select, [role="button"]) {
      background-color: rgba(15, 23, 42, 0.56) !important;
      color: #f8fafc !important;
      border-color: rgba(148, 163, 184, 0.34) !important;
    }
  ${filter}
  `;
}
