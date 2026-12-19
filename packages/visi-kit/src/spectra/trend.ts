/** A local least-squares fit over irregularly timed animation samples. */
export class RollingTrend {
  private readonly points: { time: number; value: number }[] = [];
  private fitted = 0;

  constructor(private readonly windowMs: number) {}

  reset() {
    this.points.length = 0;
    this.fitted = 0;
  }

  update(value: number, time: number): number {
    const points = this.points;
    const last = points.at(-1);
    // The IPC window can replay a sample while another signal updates.
    if (last && time < last.time) return this.fitted;
    if (last && time === last.time) {
      if (value === last.value) return this.fitted;
      points.pop();
    }
    while (points.length && (time - points[0].time > this.windowMs || points.length >= 128)) points.shift();
    points.push({ time, value });
    if (points.length < 3) return this.fitted = value;
    let meanTime = 0, meanValue = 0, min = value, max = value;
    for (const p of points) {
      meanTime += p.time - time;
      meanValue += p.value;
      min = Math.min(min, p.value);
      max = Math.max(max, p.value);
    }
    meanTime /= points.length;
    meanValue /= points.length;
    let covariance = 0, variance = 0;
    for (const p of points) {
      const x = p.time - time - meanTime;
      covariance += x * (p.value - meanValue);
      variance += x * x;
    }
    // Evaluate slightly behind the newest sample to damp single-packet jumps.
    // Never extrapolate outside the observed time or value range.
    const target = -0.2 * (time - points[0].time);
    const slope = variance > 0 ? covariance / variance : 0;
    this.fitted = Math.min(max, Math.max(min, meanValue + slope * (target - meanTime)));
    return this.fitted;
  }
}
