import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SITE_COLOR, type SiteColorSettings } from "./glass-css";

/** Persists Arc Boost inspired color tuning separately for each website origin. */
export class SiteColorStore {
  private readonly filePath: string;
  private values: Record<string, SiteColorSettings> = {};

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, "site-colors.json");
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Record<string, Partial<SiteColorSettings>>;
      for (const [origin, value] of Object.entries(parsed)) {
        if (!/^https?:\/\//i.test(origin) || !value || typeof value !== "object") continue;
        this.values[origin] = this.normalize(value);
      }
    } catch {
      this.values = {};
    }
  }

  get(origin: string): SiteColorSettings {
    return { ...(this.values[origin] ?? DEFAULT_SITE_COLOR) };
  }

  update(origin: string, patch: Partial<SiteColorSettings>): SiteColorSettings {
    if (!/^https?:\/\//i.test(origin)) return { ...DEFAULT_SITE_COLOR };
    const next = this.normalize({ ...this.get(origin), ...patch });
    if (next.enabled || next.hue !== 0 || next.saturation !== 100 || next.brightness !== 100 || next.contrast !== 100) {
      this.values[origin] = next;
    } else {
      delete this.values[origin];
    }
    this.save();
    return { ...next };
  }

  private normalize(value: Partial<SiteColorSettings>): SiteColorSettings {
    const number = (key: "hue" | "saturation" | "brightness" | "contrast", fallback: number, min: number, max: number) =>
      typeof value[key] === "number" && Number.isFinite(value[key]) ? Math.min(max, Math.max(min, value[key]!)) : fallback;
    return {
      enabled: value.enabled === true,
      hue: number("hue", 0, -180, 180),
      saturation: number("saturation", 100, 0, 200),
      brightness: number("brightness", 100, 50, 150),
      contrast: number("contrast", 100, 50, 150),
    };
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.filePath, JSON.stringify(this.values, null, 2), { encoding: "utf8", mode: 0o600 });
  }
}
