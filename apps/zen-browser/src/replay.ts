import { RollingTrend } from "@zen-visi/kit";
import type { RhythmPoint } from "../electron/journal-store";

// Fit each rate on its own measurement clock, then sample the fitted curve
// in both directions so looping never jumps from the last rate to the first.
export function fitReplay(points: RhythmPoint[]) {
  function channel(key: "pulseRateBpm" | "breathingRateBpm") {
    const trend = new RollingTrend(15000);
    const samples = points.flatMap(p => {
      const value = p[key];
      return value == null ? [] : [{ time: p.time, rate: trend.update(value, p.time) }];
    });
    return (elapsed: number) => {
      if (samples.length < 2) return samples[0]?.rate ?? null;
      const first = samples[0].time;
      const span = samples[samples.length - 1].time - first;
      const time = first + span - Math.abs(elapsed % (2 * span) - span);
      const i = samples.findIndex(p => p.time >= time);
      if (i <= 0) return samples[0].rate;
      const a = samples[i - 1], b = samples[i];
      return a.rate + (b.rate - a.rate) * (time - a.time) / (b.time - a.time);
    };
  }
  const pulse = channel("pulseRateBpm");
  const breathing = channel("breathingRateBpm");
  return (elapsed: number) => ({
    pulseRateBpm: pulse(elapsed), breathingRateBpm: breathing(elapsed),
    hasBreathTrace: false, breathPhase: 0.5,
  });
}
