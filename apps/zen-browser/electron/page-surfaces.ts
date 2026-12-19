import type { SiteColorSettings } from "./glass-css";

interface SurfaceOptions { opacity: number; colors: SiteColorSettings }
type RGB = number[];
const black = [0, 0, 0];
const white = [255, 255, 255];
const mix = (base: RGB, fill: RGB, alpha: number) =>
  base.map((c, i) => c + (fill[i] - c) * alpha);

function luminance(rgb: RGB) {
  const [r, g, b] = rgb.map(c => c <= 10.31475 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

interface Paint { native: RGB; dark: RGB; light: RGB; css: string }

// Bound contrast against both extremes of the moving avatar. If the user's
// color adjustment is too strong, back off toward the site's original fill.
export function paintLayer(native: RGB, ink: RGB, tuned: RGB, alpha: number, parent?: Paint): Paint {
  const fg = luminance(ink);
  const bg = luminance(native);
  const light = bg >= fg;
  const contrast = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  // A site's default ink may describe secondary labels rather than the
  // article. Keep faint page defaults from blanking the entire avatar.
  const target = contrast >= 4.5 ? 4.5 : Math.min(3, contrast);
  const low = parent?.dark ?? black;
  const high = parent?.light ?? white;
  const readable = (rgb: RGB, amount: number) => {
    const worst = luminance(mix(light ? low : high, rgb, amount));
    return (light ? (worst + 0.05) / (fg + 0.05) : (fg + 0.05) / (worst + 0.05)) >= target;
  };
  let fill = tuned;
  for (let i = 1; i <= 5 && !readable(fill, 1); i++) fill = mix(tuned, native, i / 5);
  const limit = !parent && contrast < 4.5 ? 0.92 : 1;
  while (alpha < limit && !readable(fill, alpha)) alpha = Math.min(limit, alpha + 0.04);
  return {
    native, dark: mix(low, fill, alpha), light: mix(high, fill, alpha),
    css: `rgba(${fill.map(Math.round).join(",")},${alpha.toFixed(2)})`,
  };
}

// Convert CSS colors (including display-p3 and oklch) in a detached pixel.
// No page pixels, images or text are sampled.
function palette(colors: SiteColorSettings) {
  const ctx = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  const cache = new Map<string, RGB | null>([["rgba(0, 0, 0, 0)", null]]);
  const filter = `hue-rotate(${colors.hue}deg) saturate(${colors.saturation}%) brightness(${colors.brightness}%) contrast(${colors.contrast}%)`;
  function read(color: string, tune = false) {
    const key = (tune ? "t" : "") + color;
    if (cache.has(key)) return cache.get(key)!;
    ctx.clearRect(0, 0, 1, 1);
    ctx.filter = tune ? filter : "none";
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    const value = a >= 230 ? [r, g, b] : null;
    if (cache.size > 512) cache.clear();
    cache.set(key, value);
    return value;
  }
  return { read, tune: (rgb: RGB) => colors.enabled ? read(`rgb(${rgb.join(",")})`, true) ?? rgb : rgb };
}

const protectedArea = 'button,input,select,textarea,dialog,[popover],[contenteditable]:not([contenteditable=false]),[role="button"],[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],[aria-modal=true]';
const containers = "main,article,section,aside,div,header,footer,nav,form,blockquote,pre,li,ul,ol,table,figure,fieldset,[role=main],[role=region]";

// Hit-test a bounded viewport grid instead of walking every node on long feeds.
function visibleContainers() {
  const result = new Set<HTMLElement>();
  const cols = Math.min(16, Math.ceil(innerWidth / 96));
  const rows = Math.min(12, Math.ceil(innerHeight / 72));
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const stack = document.elementsFromPoint((i + 0.5) * innerWidth / cols, (j + 0.5) * innerHeight / rows);
      for (const el of stack.reverse()) {
        if (el instanceof HTMLElement && !result.has(el) && el.matches(containers)) result.add(el);
      }
    }
  }
  return result;
}

const page = "data-zen-page";
const surface = "data-zen-surface";
const rounded = "data-zen-rounded";
let paletteForSite: ReturnType<typeof palette> | null = null;
let options: SurfaceOptions | null = null;
let marked = new Set<HTMLElement>();
let pending = 0;

function clear(el: HTMLElement) {
  el.removeAttribute(surface);
  el.removeAttribute(rounded);
}

function refresh() {
  pending = 0;
  if (!options || !paletteForSite || !document.body) return;
  const root = document.documentElement;
  // Disable only our rules during this synchronous read. Re-enable before paint.
  root.removeAttribute(page);
  const { read, tune } = paletteForSite;
  const bodyStyle = getComputedStyle(document.body);
  const ink = read(bodyStyle.color) ?? black;
  const base = read(bodyStyle.backgroundColor) ?? read(getComputedStyle(root).backgroundColor)
    ?? (luminance(ink) > 0.45 ? [7, 11, 20] : white);
  const tint = Math.min(0.9, Math.max(0.7, options.opacity));
  const background = paintLayer(base, ink, tune(base), tint);
  const layers = new Map<HTMLElement, Paint>();
  const corners = new Set<HTMLElement>();
  const excluded = new Set<HTMLElement>();
  for (const el of visibleContainers()) {
    if (el === document.body || el.closest(protectedArea)) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 96 || box.height < 60) continue;
    const style = getComputedStyle(el);
    if (style.position === "sticky" || style.position === "fixed" || style.backgroundImage !== "none") {
      excluded.add(el);
      continue;
    }
    const fill = read(style.backgroundColor);
    const framed = style.boxShadow !== "none" || (style.borderTopWidth !== "0px" && style.borderLeftWidth !== "0px");
    if (!fill && !framed) continue;
    let ancestor = el.parentElement;
    while (ancestor && !layers.has(ancestor) && !excluded.has(ancestor)) ancestor = ancestor.parentElement;
    if (ancestor && excluded.has(ancestor)) continue;

    const layout = box.width >= innerWidth * 0.94 && box.height >= innerHeight * 0.85;
    if (fill) {
      const parent = ancestor ? layers.get(ancestor)! : background;
      const difference = Math.max(...fill.map((c, i) => Math.abs(c - parent.native[i])));
      // Repeated page-colored wrappers should not build back up to solid white.
      const alpha = difference < 4 ? (layout ? 0 : 0.1) : Math.min(tint, 0.18 + difference / 180);
      layers.set(el, paintLayer(fill, read(style.color) ?? ink, tune(fill), alpha, parent));
    }
    if (!layout && box.width < innerWidth * 0.99 &&
        [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius]
          .every(radius => radius === "0px")) corners.add(el);
  }
  const next = new Set([...layers.keys(), ...corners]);
  for (const el of marked) if (!next.has(el)) clear(el);
  for (const el of next) {
    const layer = layers.get(el);
    if (!layer) el.removeAttribute(surface);
    else if (el.getAttribute(surface) !== layer.css) el.setAttribute(surface, layer.css);
    el.toggleAttribute(rounded, corners.has(el));
  }
  marked = next;
  root.setAttribute(page, background.css);
}

function schedule() {
  if (!pending && options && !document.hidden) pending = window.setTimeout(refresh, 120);
}

let observer: MutationObserver | undefined;
export function setPageSurfaces(next: SurfaceOptions | null) {
  if (!/^https?:$/.test(location.protocol)) return;
  options = next;
  paletteForSite = next ? palette(next.colors) : null;
  if (!options) {
    clearTimeout(pending);
    pending = 0;
    observer?.disconnect();
    observer = undefined;
    document.removeEventListener("scroll", schedule, true);
    document.removeEventListener("visibilitychange", schedule);
    window.removeEventListener("resize", schedule);
    document.documentElement.removeAttribute(page);
    for (const el of marked) clear(el);
    marked.clear();
    return;
  }
  if (!observer) {
    observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ["class", "style", "data-theme", "data-color-mode"],
    });
    document.addEventListener("scroll", schedule, { capture: true, passive: true });
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("resize", schedule);
  }
  clearTimeout(pending);
  refresh();
}
