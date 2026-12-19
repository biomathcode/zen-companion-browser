import type { MeasurementLike, SpectraMetricsLike } from "@zen-visi/kit";
import fs from "node:fs";
import path from "node:path";

export interface RhythmPoint {
  time: number;
  pulseRateBpm: number | null;
  breathingRateBpm: number | null;
}

function validRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export interface JournalEntry {
  id: string;
  endedAt: string;
  durationSec: number;
  kind: "meditation" | "cowork";
  endingFeeling: string;
  avgPulseBpm: number | null;
  avgBreathingBpm: number | null;
  avgHrvRmssdMs: number | null;
}

/**
 * Consent-gated local wellness journal stored in `userData/wellness-journal.jsonl`.
 */
export class JournalStore {
  private readonly filePath: string;

  private readonly rhythmPath: string;
  private buckets = new Map<number, { pulse: number; pulses: number; breath: number; breaths: number }>();
  private lastStamp = { pulse: 0, breath: 0 };

  constructor(userDataDir: string) {
    this.rhythmPath = path.join(userDataDir, "last-rhythm.json");
    this.filePath = path.join(userDataDir, "wellness-journal.jsonl");
  }

  append(entry: Omit<JournalEntry, "id" | "endedAt">, allowed: boolean): JournalEntry | null {
    if (!allowed) return null;
    const full: JournalEntry = {
      ...entry,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      endedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.filePath, `${JSON.stringify(full)}\n`, { encoding: "utf8", mode: 0o600 });
    return full;
  }

  list(limit = 50): JournalEntry[] {
    try {
      if (!fs.existsSync(this.filePath)) return [];
      const lines = fs.readFileSync(this.filePath, "utf8").trim().split("\n").filter(Boolean);
      return lines
        .slice(-limit)
        .map((line) => JSON.parse(line) as JournalEntry)
        .reverse();
    } catch {
      return [];
    }
  }

  // Aggregate only accepted samples. The IPC window can repeat the same
  // measurement for several seconds while unrelated channels update.
  record(metrics: SpectraMetricsLike, now: number) {
    const time = Math.floor(now / 3000) * 3000;
    const bucket = this.buckets.get(time) ?? { pulse: 0, pulses: 0, breath: 0, breaths: 0 };
    const add = (key: "pulse" | "breath", item: MeasurementLike | undefined) => {
      if (!item?.stable || !validRate(item.value) || !validRate(item.confidence) ||
          item.confidence < (key === "pulse" ? 40 : 45) || item.confidence > 100) return;
      const stamp = Number(item.timestamp) || now * 1000;
      if (stamp <= this.lastStamp[key]) return;
      this.lastStamp[key] = stamp;
      bucket[key] += item.value;
      bucket[key === "pulse" ? "pulses" : "breaths"]++;
    };
    add("pulse", metrics.cardio?.pulseRate?.at(-1));
    add("breath", metrics.breathing?.rate?.at(-1));
    if (bucket.pulses || bucket.breaths) this.buckets.set(time, bucket);
    if (this.buckets.size > 200) this.buckets.delete(this.buckets.keys().next().value!);
  }

  finishRhythm(allowed: boolean) {
    const points: RhythmPoint[] = [];
    const start = this.buckets.keys().next().value ?? 0;
    if (allowed) for (const [time, b] of this.buckets) {
      points.push({
        time: time - start,
        pulseRateBpm: b.pulses ? Math.round(b.pulse / b.pulses * 10) / 10 : null,
        breathingRateBpm: b.breaths ? Math.round(b.breath / b.breaths * 10) / 10 : null,
      });
    }
    this.buckets.clear();
    this.lastStamp = { pulse: 0, breath: 0 };
    if (!points.length) return;
    try {
      fs.mkdirSync(path.dirname(this.rhythmPath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.rhythmPath, JSON.stringify(points), { mode: 0o600 });
    } catch {
      console.warn("Could not save local animation rhythm.");
    }
  }

  previousRhythm(): RhythmPoint[] {
    try {
      const points: RhythmPoint[] = JSON.parse(fs.readFileSync(this.rhythmPath, "utf8"));
      if (Array.isArray(points) && points.length && points.length <= 200 &&
          points.every((p, i) => Number.isFinite(p.time) && (i ? p.time > points[i - 1].time : p.time === 0) &&
            (p.pulseRateBpm === null || validRate(p.pulseRateBpm)) &&
            (p.breathingRateBpm === null || validRate(p.breathingRateBpm)))) return points;
    } catch { /* Older journals contain only whole-session averages. */ }
    const entry = this.list().find(e => validRate(e.avgPulseBpm) || validRate(e.avgBreathingBpm));
    return entry ? [{
      time: 0,
      pulseRateBpm: validRate(entry.avgPulseBpm) ? entry.avgPulseBpm : null,
      breathingRateBpm: validRate(entry.avgBreathingBpm) ? entry.avgBreathingBpm : null,
    }] : [];
  }

  wipe(): void {
    this.finishRhythm(false);
    for (const file of [this.filePath, this.rhythmPath]) fs.rmSync(file, { force: true });
  }
}
