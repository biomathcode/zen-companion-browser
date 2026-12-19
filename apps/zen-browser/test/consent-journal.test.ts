import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConsentStore } from "../electron/consent-store";
import { buildTabGlassCss } from "../electron/glass-css";
import { paintLayer } from "../electron/page-surfaces";
import { JournalStore } from "../electron/journal-store";

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zen-browser-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("ConsentStore (fail-closed privacy)", () => {
  it("defaults to camera, journal, and telemetry all disabled", () => {
    const store = new ConsentStore(makeTmpDir());
    const state = store.get();
    expect(state.decided).toBe(false);
    expect(state.cameraConsent).toBe(false);
    expect(state.localJournalConsent).toBe(false);
    expect(state.telemetryOptIn).toBe(false);
    expect(store.hasCameraConsent()).toBe(false);
  });

  it("rejects truthy strings on disk and clears dependent choices when camera access ends", () => {
    const dir = makeTmpDir();
    const store = new ConsentStore(dir);
    const granted = store.update({ cameraConsent: true, autoResumeOnLaunch: true, telemetryOptIn: true });
    fs.writeFileSync(path.join(dir, "consent.json"), JSON.stringify({ ...granted, cameraConsent: "false" }));
    expect(new ConsentStore(dir).hasCameraConsent()).toBe(false);
    const next = store.update({ cameraConsent: false });
    expect(next.autoResumeOnLaunch).toBe(false);
    expect(next.telemetryOptIn).toBe(false);
  });

  it("persists explicit consent and revokes cleanly", () => {
    const dir = makeTmpDir();
    const store = new ConsentStore(dir);
    store.update({ cameraConsent: true, localJournalConsent: true, telemetryOptIn: false });
    expect(store.hasCameraConsent()).toBe(true);

    const reloaded = new ConsentStore(dir);
    expect(reloaded.hasCameraConsent()).toBe(true);
    expect(reloaded.get().telemetryOptIn).toBe(false);

    reloaded.revokeAll();
    expect(reloaded.hasCameraConsent()).toBe(false);
    expect(reloaded.get().localJournalConsent).toBe(false);
  });
});

describe("JournalStore (consent-gated)", () => {
  it("keeps only accepted rate averages from the last allowed capture and wipes replay", () => {
    const dir = makeTmpDir();
    const store = new JournalStore(dir);
    const pulse = (value: number, timestamp: number) => ({ cardio: { pulseRate: [{ stable: true, value, confidence: 80, timestamp }] } });
    store.record(pulse(72, 1), 0);
    store.finishRhythm(false);
    expect(store.previousRhythm()).toEqual([]);
    store.record(pulse(60, 1), 0);
    store.record(pulse(60, 1), 100);
    store.record(pulse(80, 2), 200);
    store.record({ breathing: { rate: [{ stable: false, value: 12, confidence: 90 }] } }, 300);
    store.finishRhythm(true);
    expect(new JournalStore(dir).previousRhythm()).toEqual([{ time: 0, pulseRateBpm: 70, breathingRateBpm: null }]);
    store.wipe();
    expect(store.previousRhythm()).toEqual([]);
  });

  it("refuses to write when consent is false and wipes cleanly when consented", () => {
    const store = new JournalStore(makeTmpDir());
    const blocked = store.append(
      {
        durationSec: 60,
        kind: "meditation",
        endingFeeling: "calm",
        avgPulseBpm: 65,
        avgBreathingBpm: 7,
        avgHrvRmssdMs: 55,
      },
      false,
    );
    expect(blocked).toBeNull();
    expect(store.list()).toHaveLength(0);

    const saved = store.append(
      {
        durationSec: 90,
        kind: "meditation",
        endingFeeling: "warm",
        avgPulseBpm: 62,
        avgBreathingBpm: 6.5,
        avgHrvRmssdMs: 64,
      },
      true,
    );
    expect(saved).not.toBeNull();
    expect(store.list()).toHaveLength(1);

    store.wipe();
    expect(store.list()).toHaveLength(0);
  });
});

describe("buildTabGlassCss (frosted glass overlay)", () => {
  it("generates transparent body + readable contrast rules in dark and light frosted modes", () => {
    const dark = buildTabGlassCss({ theme: "dark", mode: "frosted", opacity: 0.62, blurPx: 10, zoom: 1.65 }, "light");
    expect(dark).toContain("background: rgba(7, 11, 20, 0.62)");
    expect(dark).toContain("background: transparent !important");
    expect(dark).toContain("color: #e2e8f0 !important");

    const light = buildTabGlassCss({ theme: "light", mode: "frosted", opacity: 0.7, blurPx: 12, zoom: 1.65 }, "dark");
    expect(light).toContain("rgba(248, 250, 252, 0.70)");
    expect(light).toContain("color: #0f172a !important");

    expect(buildTabGlassCss({ theme: "dark", mode: "off", opacity: 0.62, blurPx: 10, zoom: 1.65 })).toBe("");
  });

  it("lets the avatar show through page backgrounds without changing site text or controls", () => {
    const css = buildTabGlassCss({ theme: "dark", mode: "behind", opacity: 0.82, blurPx: 4, zoom: 1 }, "light");
    expect(css).toContain("background-color: rgba(248, 250, 252, 0.82)");
    expect(css).toContain("body {");
    expect(css).toContain("attr(data-zen-surface type(<color>))");
    expect(css).toContain("border-radius: 14px");
    expect(css).toContain("background-color: transparent");
    expect(css).not.toContain(" color:");
    expect(css).not.toContain("button");
    expect(css).not.toContain("div,");
    expect(css).not.toContain("opacity:");
  });

  it("protects contrast in both themes and avoids stacking identical opaque backgrounds", () => {
    const dark = [20, 20, 20], light = [255, 255, 255];
    const base = paintLayer(light, dark, light, 0.76);
    const wrapper = paintLayer(light, dark, light, 0, base);
    expect(wrapper.dark).toEqual(base.dark);
    expect(wrapper.light).toEqual(base.light);
    expect(paintLayer(dark, light, light, 0.7).light[0]).toBeLessThan(120);
    expect(paintLayer(light, dark, dark, 0.7).dark[0]).toBeGreaterThan(120);
  });

  it("applies site adjustments to fills without filtering the entire page in behind mode", () => {
    const css = buildTabGlassCss({ theme: "dark", mode: "behind", opacity: 0.8, blurPx: 3, zoom: 1 }, "light",
      { enabled: true, hue: 25, saturation: 120, contrast: 110, brightness: 90 });
    expect(css).not.toContain("filter:");
  });
});
