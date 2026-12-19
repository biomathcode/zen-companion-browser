import { describe, expect, it } from "vitest";
import { presage } from "@smartspectra/node-sdk/messages";
import { SpectraAffectBridge } from "@zen-visi/kit";
import { SignalWindow } from "../electron/signals";
import { rhythm } from "../src/session";

function encode(payload: Parameters<typeof presage.smartspectra.Metrics.encode>[0]) {
  return presage.smartspectra.Metrics.encode(payload).finish();
}

describe("SmartSpectra to avatar", () => {
  it("combines sparse packets without losing numeric expression enums and expires stale samples", () => {
    const signals = new SignalWindow();
    signals.ingest(encode({
      face: { expression: [{ stable: true, scores: [{ type: presage.smartspectra.ExpressionType.HAPPY, confidence: 86 }] }] },
      cardio: { pulseRate: [{ value: 63, stable: true, confidence: 80 }] },
    }), 0);
    signals.ingest(encode({ breathing: { rate: [{ value: 8, stable: true, confidence: 75 }] } }), 500);
    const bridge = new SpectraAffectBridge({ smoothingAlpha: 1 });
    const current = bridge.ingest(signals.read(600));
    expect(current.dominantExpression).toBe("happy");
    expect(current.nearestFeeling).toBe("calm");
    expect(current.pulseRateBpm).toBe(63);
    expect(bridge.ingest(signals.read(2100)).dominantExpression).toBeNull();
    expect(bridge.ingest(signals.read(5100)).pulseRateBpm).toBeNull();
    expect(bridge.ingest(signals.read(5100)).breathingRateBpm).toBe(8);
    signals.clear();
    expect(bridge.ingest(signals.read(5100)).breathingRateBpm).toBeNull();
  });

  it("fits animation to distinct timestamps without smoothing the displayed rates", () => {
    const bridge = new SpectraAffectBridge();
    const frame = (second: number, value: number) => {
      const sample = { value, timestamp: second * 1e6, stable: true, confidence: 90 };
      return bridge.ingest({ cardio: { pulseRate: [sample] }, breathing: { rate: [{ ...sample, value: value / 5 }] } });
    };
    frame(1, 60);
    frame(2, 65);
    const latest = frame(5, 80);
    expect(latest.pulseRateBpm).toBe(80);
    expect(latest.breathingRateBpm).toBe(16);
    expect(latest.animation?.pulseRateBpm).toBeCloseTo(76);
    expect(latest.animation?.breathingRateBpm).toBeCloseTo(15.2);
    expect(frame(5, 80).animation).toEqual(latest.animation);
    expect(bridge.ingest({}).animation?.pulseRateBpm).toBeNull();
    expect(frame(16, 70).animation?.pulseRateBpm).toBe(70);
    bridge.reset();
    expect(frame(1, 82).animation?.pulseRateBpm).toBe(82);
  });

  it("orders incoming packets independently for each rate", () => {
    const signals = new SignalWindow();
    signals.ingest(encode({ breathing: { rate: [{ value: 12 }] } }), 0, 3000);
    signals.ingest(encode({ cardio: { pulseRate: [{ value: 65 }] } }), 1, 2000);
    signals.ingest(encode({ cardio: { pulseRate: [{ value: 80 }] } }), 2, 1000);
    expect(signals.read(3).cardio?.pulseRate?.[0].value).toBe(65);
    expect(signals.read(3).breathing?.rate?.[0].value).toBe(12);
  });

  it("clears chest measurements without discarding a fresh pulse", () => {
    const signals = new SignalWindow();
    signals.ingest(encode({
      cardio: { pulseRate: [{ value: 70, confidence: 85, stable: true }] },
      breathing: { rate: [{ value: 14, confidence: 90, stable: true }], upperTrace: [{ value: 1 }], lowerTrace: [{ value: 2 }] },
    }), 0);
    signals.clearBreathing();
    expect(signals.read(1).breathing).toEqual({ rate: [], upperTrace: [], lowerTrace: [] });
    expect(new SpectraAffectBridge().ingest(signals.read(1)).pulseRateBpm).toBe(70);
  });

  it("distinguishes missing rates from decoded but unreliable rates", () => {
    const signals = new SignalWindow();
    signals.ingest(encode({ breathing: { rate: [{ value: 14, confidence: 44, stable: true }] } }), 0);
    const metrics = signals.read(10);
    expect(metrics.breathing?.rate).toHaveLength(1);
    expect(metrics.cardio?.pulseRate).toHaveLength(0);
    expect(new SpectraAffectBridge().ingest(metrics).breathingRateBpm).toBeNull();
  });

  it("rejects unreliable latest values and does not backfill a previous good reading", () => {
    const bridge = new SpectraAffectBridge();
    const bad = bridge.ingest({
      breathing: { rate: [{ value: 10, confidence: 90 }, { value: 9, confidence: 0, stable: true }] },
      cardio: { pulseRate: [{ value: 80, confidence: 98, stable: false }], hrv: [{ confidence: 10, rmssd: 100 }] },
      face: { talking: [{ detected: true, stable: false }] },
    });
    expect(bad.signalQuality).toBe(0);
    expect(bad.talking).toBe(false);
    expect(bad.stressScore).toBeNull();
  });

  it("responds to regular cycles and drops the cue after a gap or lost trace", () => {
    const bridge = new SpectraAffectBridge({ smoothingAlpha: 1 });
    function sample(ms: number) {
      const value = Math.cos(ms * 2 * Math.PI / 5000);
      return bridge.ingest({ breathing: { upperTrace: [{ value, stable: true }] } }, ms);
    }
    for (let ms = 0; ms < 16000; ms += 100) sample(ms);
    expect(sample(16000).steadyBreathing).toBe(true);
    expect(sample(16100).nearestFeeling).toBe("calm");
    expect(sample(24000).steadyBreathing).toBe(false);
    expect(bridge.ingest({}, 25000).hasBreathTrace).toBe(false);
  });

  it("follows small relative chest movements and recalibrates when switching to the abdomen", () => {
    const bridge = new SpectraAffectBridge();
    const sample = (value: number) => bridge.ingest({ breathing: { upperTrace: [{ value, stable: true }] } });
    expect(sample(0.031).hasBreathTrace).toBe(false);
    expect(sample(0.032).breathPhase).toBeGreaterThan(0.5);
    expect(sample(0.030).breathPhase).toBeLessThan(0.5);
    const switched = bridge.ingest({ breathing: { lowerTrace: [{ value: 50, stable: true }] } });
    expect(switched.hasBreathTrace).toBe(false);
    expect(switched.breathPhase).toBe(0.5);
    bridge.reset();
    expect(sample(0.031).hasBreathTrace).toBe(false);
  });
});

describe("Shared breathing guide", () => {
  it.each([["even", 8], ["gentle", 10], ["hold", 12]] as const)("keeps %s cues and shader phase synchronized", (pace, duration) => {
    const state = { start: 1000, pace };
    expect(rhythm(state, 1000).phase).toBe(0);
    expect(rhythm(state, 5000).phase).toBe(1);
    expect(rhythm(state, 5000).cue).toBe(pace === "hold" ? "Hold gently" : "Breathe out");
    expect(rhythm(state, 7000).cue).toBe("Breathe out");
    expect(rhythm(state, 1000 + duration * 1000).phase).toBe(0);
  });
});
