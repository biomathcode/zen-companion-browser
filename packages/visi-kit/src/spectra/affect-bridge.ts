import { RollingTrend } from "./trend.ts";
import type { Activity } from "../core/activities.ts";
import type { AccentName } from "../core/accents.ts";
import type { FeelingName } from "../core/feelings.ts";
import { clampPad, nearestFeeling, sharesAt } from "../core/pad.ts";
import type { Pad } from "../core/types.ts";

/**
 * Lightweight structural mirror of `@smartspectra/node-sdk/messages` `IMetrics`
 * so `@zen-visi/kit` stays decoupled from Node-only protobuf runtime imports.
 */
export interface MeasurementLike {
  value?: number | null;
  stable?: boolean | null;
  confidence?: number | null;
  timestamp?: number | { toNumber?: () => number } | null;
}

export interface DetectionStatusLike {
  detected?: boolean | null;
  stable?: boolean | null;
  timestamp?: number | { toNumber?: () => number } | null;
}

export interface ExpressionScoreLike {
  type?: number | null;
  confidence?: number | null;
}

export interface ExpressionLike {
  stable?: boolean | null;
  scores?: ExpressionScoreLike[] | null;
}

export interface HrvLike {
  rmssd?: number | null;
  meanNn?: number | null;
  sdnn?: number | null;
  baevsky?: number | null;
  confidence?: number | null;
  stable?: boolean | null;
}

export interface SpectraMetricsLike {
  breathing?: {
    rate?: MeasurementLike[] | null;
    upperTrace?: MeasurementLike[] | null;
    lowerTrace?: MeasurementLike[] | null;
  } | null;
  cardio?: {
    pulseRate?: MeasurementLike[] | null;
    hrv?: HrvLike[] | null;
  } | null;
  face?: {
    blinking?: DetectionStatusLike[] | null;
    talking?: DetectionStatusLike[] | null;
    expression?: ExpressionLike[] | null;
  } | null;
  eda?: {
    trace?: MeasurementLike[] | null;
  } | null;
}

/** SmartSpectra ExpressionType enum wire values from `generated.d.ts`. */
export const SpectraExpressionType = {
  UNSPECIFIED: 0,
  ANGRY: 1,
  CONTEMPT: 2,
  DISGUST: 3,
  FEAR: 4,
  HAPPY: 5,
  NEUTRAL: 6,
  SAD: 7,
  SURPRISE: 8,
} as const;

export interface AffectSnapshot {
  timestampMs: number;
  pad: Pad;
  nearestFeeling: FeelingName;
  shares: Record<FeelingName, number>;
  pulseRateBpm: number | null;
  breathingRateBpm: number | null;
  /** Smoothed animation cadence. The rate fields above remain the accepted readings. */
  animation?: { pulseRateBpm: number | null; breathingRateBpm: number | null };
  hrvRmssdMs: number | null;
  baevskyStress: number | null;
  stressScore: number | null;
  edaProxy: number | null;
  breathPhase: number;
  hasBreathTrace?: boolean;
  steadyBreathing?: boolean;
  talking: boolean;
  blinking: boolean;
  dominantExpression: string | null;
  recommendedActivity: Activity;
  recommendedAccent: AccentName | null;
  signalQuality: number;
}

export interface AffectBridgeOptions {
  /** EMA smoothing factor (0..1). Lower is smoother/calmer. Default 0.22. */
  smoothingAlpha?: number;
  /** Baseline resting heart rate used to center arousal. Default 70 bpm. */
  baselinePulseBpm?: number;
  /** Baseline breathing rate used to center arousal. Default 14 br/min. */
  baselineBreathBpm?: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const clamp11 = (v: number) => clamp(v, -1, 1);
const clamp01 = (v: number) => clamp(v, 0, 1);

function sampleTime(item: MeasurementLike | null, nowMs: number) {
  const stamp = item?.timestamp;
  const us = typeof stamp === "number" ? stamp : stamp?.toNumber?.();
  return us && Number.isFinite(us) && us > 0 ? us / 1000 : nowMs;
}

function positive(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function lastValidMeasurement(
  list: MeasurementLike[] | null | undefined,
  minConfidence = 0,
): MeasurementLike | null {
  const item = list?.at(-1);
  if (!item || !Number.isFinite(item.value) || item.stable === false) return null;
  if (minConfidence && !reliable(item, minConfidence)) return null;
  return item;
}

function reliable(sample: { stable?: boolean | null; confidence?: number | null }, minimum: number) {
  if (sample.stable === false) return false;
  if (sample.confidence == null) return sample.stable === true;
  return Number.isFinite(sample.confidence) && sample.confidence >= minimum && sample.confidence <= 100;
}

function lastDetection(list: DetectionStatusLike[] | null | undefined): boolean {
  if (!list || list.length === 0) return false;
  const item = list[list.length - 1];
  return item?.stable !== false && item?.detected === true;
}

const EXPRESSION_NAMES: Record<number, string> = {
  1: "angry",
  2: "contempt",
  3: "disgust",
  4: "fear",
  5: "happy",
  6: "neutral",
  7: "sad",
  8: "surprise",
};

const EXPRESSION_PAD_OFFSETS: Record<number, Pad> = {
  [SpectraExpressionType.ANGRY]: { pleasure: -0.75, arousal: 0.65, dominance: 0.5 },
  [SpectraExpressionType.CONTEMPT]: { pleasure: -0.55, arousal: -0.25, dominance: 0.6 },
  [SpectraExpressionType.DISGUST]: { pleasure: -0.7, arousal: 0.2, dominance: 0.2 },
  [SpectraExpressionType.FEAR]: { pleasure: -0.75, arousal: 0.8, dominance: -0.7 },
  [SpectraExpressionType.HAPPY]: { pleasure: 0.85, arousal: 0.35, dominance: 0.3 },
  [SpectraExpressionType.NEUTRAL]: { pleasure: 0.15, arousal: -0.2, dominance: 0.1 },
  [SpectraExpressionType.SAD]: { pleasure: -0.7, arousal: -0.55, dominance: -0.5 },
  [SpectraExpressionType.SURPRISE]: { pleasure: 0.1, arousal: 0.85, dominance: -0.35 },
};

/**
 * Fuses SmartSpectra physiological + facial expression packets into smoothed
 * PAD coordinates, breathing phase, and gentle companion gestures.
 */
export class SpectraAffectBridge {
  private readonly alpha: number;
  private readonly baselinePulseBpm: number;
  private readonly baselineBreathBpm: number;

  private pad: Pad = { pleasure: 0.25, arousal: -0.2, dominance: 0.15 };
  private readonly pulseTrend = new RollingTrend(8000);
  private readonly breathingTrend = new RollingTrend(8000);
  private readonly phaseTrend = new RollingTrend(450);
  private breathPhase = 0.5;
  private traceMin = Infinity;
  private traceMax = -Infinity;
  private traceSource = "";
  private belowMidpoint = false;
  private lastRise: number | null = null;
  private lastPeriod = 0;
  private steady = false;
  private wasTalking = false;
  private lastAccentAt = 0;

  constructor(options: AffectBridgeOptions = {}) {
    this.alpha = clamp(options.smoothingAlpha ?? 0.22, 0.02, 1);
    this.baselinePulseBpm = options.baselinePulseBpm ?? 70;
    this.baselineBreathBpm = options.baselineBreathBpm ?? 14;
  }

  get currentPad(): Pad {
    return { ...this.pad };
  }

  reset(): void {
    this.pad = { pleasure: 0.25, arousal: -0.2, dominance: 0.15 };
    this.breathPhase = 0.5;
    this.pulseTrend.reset();
    this.breathingTrend.reset();
    this.traceMin = Infinity;
    this.traceMax = -Infinity;
    this.clearRhythm();
    this.wasTalking = false;
    this.lastAccentAt = 0;
  }

  private clearRhythm() {
    this.phaseTrend.reset();
    this.traceSource = "";
    this.belowMidpoint = false;
    this.lastRise = null;
    this.lastPeriod = 0;
    this.steady = false;
  }

  // Compare two complete cycles. Separate low/high crossing thresholds
  // keep small reversals near the midpoint from counting as extra breaths.
  private trackRhythm(now: number) {
    if (this.lastRise !== null && now - this.lastRise > (this.lastPeriod || 12000) * 1.5) {
      this.steady = false;
    }
    if (this.breathPhase < 0.35) this.belowMidpoint = true;
    if (!this.belowMidpoint || this.breathPhase < 0.65) return;
    this.belowMidpoint = false;
    if (this.lastRise !== null) {
      const period = now - this.lastRise;
      const valid = period >= 2000 && period <= 16000;
      this.steady = valid && Math.abs(period - this.lastPeriod) <= this.lastPeriod * 0.18;
      this.lastPeriod = valid ? period : 0;
    }
    this.lastRise = now;
  }

  ingest(metrics: SpectraMetricsLike, nowMs = Date.now()): AffectSnapshot {
    // Confidence thresholds follow SmartSpectra model cards:
    // pulse >= 40, breathing >= 45, HRV >= 50.
    const pulse = lastValidMeasurement(metrics.cardio?.pulseRate, 40);
    const breath = lastValidMeasurement(metrics.breathing?.rate, 45);
    const eda = lastValidMeasurement(metrics.eda?.trace, 0);

    const candidate = metrics.cardio?.hrv?.at(-1);
    const hrv = candidate && reliable(candidate, 50) ? candidate : null;

    // The traces carry relative motion, with different baselines for chest and abdomen.
    const upper = lastValidMeasurement(metrics.breathing?.upperTrace);
    const trace = upper ?? lastValidMeasurement(metrics.breathing?.lowerTrace);
    const source = upper ? "chest" : "abdomen";
    let hasBreathTrace = false;
    if (trace?.value != null) {
      const value = trace.value;
      if (this.traceSource !== source) {
        this.clearRhythm();
        this.traceSource = source;
        this.traceMin = this.traceMax = value;
        this.breathPhase = 0.5;
      }
      this.traceMin = Math.min(this.traceMin * 0.995 + value * 0.005, value);
      this.traceMax = Math.max(this.traceMax * 0.995 + value * 0.005, value);
      const span = this.traceMax - this.traceMin;
      if (span > 1e-5) {
        hasBreathTrace = true;
        const phase = clamp01((value - this.traceMin) / span);
        this.breathPhase += (this.phaseTrend.update(phase, sampleTime(trace, nowMs)) - this.breathPhase) * 0.4;
        this.trackRhythm(nowMs);
      }
    } else if (this.traceSource) {
      this.clearRhythm();
      this.breathPhase = 0.5;
    }

    // Facial expression weighted PAD contribution.
    let exprPleasure = 0;
    let exprArousal = 0;
    let exprDominance = 0;
    let exprWeightSum = 0;
    let dominantExpression: string | null = null;
    let dominantScore = 0;

    const exprList = metrics.face?.expression;
    if (exprList && exprList.length > 0) {
      const latestExpr = exprList[exprList.length - 1];
      for (const score of latestExpr?.stable === false ? [] : latestExpr?.scores ?? []) {
        const type = score.type ?? 0;
        const conf = clamp01((score.confidence ?? 0) / 100);
        const offset = EXPRESSION_PAD_OFFSETS[type];
        if (!offset || !Number.isFinite(conf) || conf <= 0.02) continue;
        exprPleasure += offset.pleasure * conf;
        exprArousal += offset.arousal * conf;
        exprDominance += offset.dominance * conf;
        exprWeightSum += conf;
        if (conf > dominantScore) {
          dominantScore = conf;
          dominantExpression = EXPRESSION_NAMES[type] ?? null;
        }
      }
    }

    const pulseRateBpm = positive(pulse?.value);
    const breathingRateBpm = positive(breath?.value);
    const pulseBpm = pulseRateBpm == null ? null : this.pulseTrend.update(pulseRateBpm, sampleTime(pulse, nowMs));
    const breathBpm = breathingRateBpm == null ? null : this.breathingTrend.update(breathingRateBpm, sampleTime(breath, nowMs));
    const rmssd = positive(hrv?.rmssd);
    const baevsky = positive(hrv?.baevsky);
    const edaProxy = typeof eda?.value === "number" ? eda.value : null;

    // Stress normalization from Baevsky index (typical resting ~40-150, elevated >250)
    // and HRV RMSSD (higher RMSSD => calmer/parasympathetic tone).
    let stressScore: number | null = null;
    if (baevsky !== null || rmssd !== null) {
      const bNorm = baevsky !== null ? clamp01((baevsky - 60) / 280) : 0.35;
      const rNorm = rmssd !== null ? clamp01(1 - (rmssd - 15) / 70) : 0.35;
      stressScore = clamp01(0.55 * bNorm + 0.45 * rNorm);
    }

    // Target PAD computation.
    let targetPleasure = exprWeightSum > 0 ? exprPleasure / exprWeightSum : 0.25;
    let targetArousal = exprWeightSum > 0 ? (exprArousal / exprWeightSum) * 0.45 : -0.2;
    let targetDominance = exprWeightSum > 0 ? (exprDominance / exprWeightSum) * 0.55 : 0.15;

    let arousalSignals = exprWeightSum > 0 ? 0.45 : 0;
    if (pulseBpm !== null) {
      const pulseOffset = clamp11((pulseBpm - this.baselinePulseBpm) / 28);
      targetArousal += pulseOffset * 0.45;
      arousalSignals += 0.45;
    }
    if (breathBpm !== null) {
      const breathOffset = clamp11((breathBpm - this.baselineBreathBpm) / 7);
      targetArousal += breathOffset * 0.45;
      arousalSignals += 0.45;
    }
    if (stressScore !== null) {
      targetArousal += (stressScore * 2 - 1) * 0.4;
      targetPleasure -= stressScore * 0.3;
      targetDominance -= (stressScore - 0.4) * 0.45;
      arousalSignals += 0.4;
    }
    if (arousalSignals > 0) {
      targetArousal = clamp11(targetArousal / Math.max(1, arousalSignals));
    }

    // A steady or slower measured rhythm biases the companion toward its calm palette.
    // It is a visual cue, independent of any assessment of the person.
    const steadyBreathing = hasBreathTrace && this.steady;
    if (breathBpm !== null || steadyBreathing) {
      const slow = breathBpm === null ? 0 : clamp01((this.baselineBreathBpm - breathBpm) / 6);
      const calm = Math.max(slow, steadyBreathing ? 0.85 : 0);
      targetPleasure += (0.78 - targetPleasure) * calm * 0.75;
      targetArousal += (-1 - targetArousal) * calm * 0.72;
      targetDominance += (0.4 - targetDominance) * calm * 0.65;
    }
    const target = clampPad({
      pleasure: targetPleasure,
      arousal: targetArousal,
      dominance: targetDominance,
    });

    this.pad = clampPad({
      pleasure: this.pad.pleasure + (target.pleasure - this.pad.pleasure) * this.alpha,
      arousal: this.pad.arousal + (target.arousal - this.pad.arousal) * this.alpha,
      dominance: this.pad.dominance + (target.dominance - this.pad.dominance) * this.alpha,
    });

    const talking = lastDetection(metrics.face?.talking);
    const blinking = lastDetection(metrics.face?.blinking);

    let recommendedActivity: Activity = talking ? "listening" : "idle";
    let recommendedAccent: AccentName | null = null;
    if (talking && !this.wasTalking && nowMs - this.lastAccentAt > 2500) {
      recommendedAccent = "soft-nod";
      this.lastAccentAt = nowMs;
    } else if (!talking && this.wasTalking && nowMs - this.lastAccentAt > 2500) {
      recommendedAccent = "tilt";
      this.lastAccentAt = nowMs;
    } else if (stressScore !== null && stressScore > 0.72 && nowMs - this.lastAccentAt > 12000) {
      recommendedAccent = "lean-in";
      this.lastAccentAt = nowMs;
    }
    this.wasTalking = talking;

    const qualityParts = [
      pulseBpm !== null ? 1 : 0,
      breathBpm !== null ? 1 : 0,
      exprWeightSum > 0 ? 1 : 0,
      hrv !== null ? 1 : 0,
    ];
    const signalQuality = qualityParts.reduce((a, b) => a + b, 0) / qualityParts.length;

    return {
      timestampMs: nowMs,
      pad: { ...this.pad },
      nearestFeeling: nearestFeeling(this.pad),
      shares: sharesAt(this.pad),
      pulseRateBpm,
      breathingRateBpm,
      animation: { pulseRateBpm: pulseBpm, breathingRateBpm: breathBpm },
      hrvRmssdMs: rmssd,
      baevskyStress: baevsky,
      stressScore,
      edaProxy,
      breathPhase: this.breathPhase,
      hasBreathTrace,
      steadyBreathing,
      talking,
      blinking,
      dominantExpression,
      recommendedActivity,
      recommendedAccent,
      signalQuality,
    };
  }
}

export class AffectHistory {
  private readonly maxPoints: number;
  private readonly points: AffectSnapshot[] = [];

  constructor(maxPoints = 160) {
    this.maxPoints = maxPoints;
  }

  push(snapshot: AffectSnapshot): void {
    this.points.push(snapshot);
    if (this.points.length > this.maxPoints) {
      this.points.splice(0, this.points.length - this.maxPoints);
    }
  }

  all(): readonly AffectSnapshot[] {
    return this.points;
  }

  clear(): void {
    this.points.length = 0;
  }
}
