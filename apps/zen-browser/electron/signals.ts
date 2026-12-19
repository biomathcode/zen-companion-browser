import { presage } from "@smartspectra/node-sdk/messages";
import type { SpectraMetricsLike } from "@zen-visi/kit";

// SDK groups arrive independently. Keep only each channel's newest sample,
// retaining protobuf defaults and numeric expression enums across IPC.
export class SignalWindow {
  private readonly samples = new Map<string, { at: number; packetUs: number; sample: object }>();

  clear() {
    this.samples.clear();
  }

  clearBreathing() {
    for (const key of ["rate", "upperTrace", "lowerTrace"]) this.samples.delete(key);
  }

  ingest(bytes: Uint8Array, now: number, packetUs = now * 1000) {
    const Metrics = presage.smartspectra.Metrics;
    const decoded = Metrics.decode(bytes);
    const latest = <T>(list?: T[] | null) => list?.slice(-1);
    const compact = Metrics.create({
      breathing: {
        rate: latest(decoded.breathing?.rate),
        upperTrace: latest(decoded.breathing?.upperTrace),
        lowerTrace: latest(decoded.breathing?.lowerTrace),
      },
      cardio: { pulseRate: latest(decoded.cardio?.pulseRate), hrv: latest(decoded.cardio?.hrv) },
      face: { talking: latest(decoded.face?.talking), expression: latest(decoded.face?.expression) },
    });
    const groups = Metrics.toObject(compact, { defaults: true, longs: Number });
    for (const group of ["breathing", "cardio", "face"]) {
      for (const [key, list] of Object.entries(groups[group])) {
        if (!Array.isArray(list) || !list.length) continue;
        // A slower pulse packet can arrive behind a newer breathing packet.
        const previous = this.samples.get(key);
        if (previous && packetUs < previous.packetUs) continue;
        this.samples.set(key, { at: now, packetUs, sample: list[0] });
      }
    }
  }

  read(now: number): SpectraMetricsLike {
    const get = (key: string, ttl: number) => {
      const entry = this.samples.get(key);
      return entry && now - entry.at < ttl ? [entry.sample] : [];
    };
    return {
      breathing: { rate: get("rate", 5000), upperTrace: get("upperTrace", 1200), lowerTrace: get("lowerTrace", 1200) },
      cardio: { pulseRate: get("pulseRate", 5000), hrv: get("hrv", 8000) },
      face: { talking: get("talking", 1200), expression: get("expression", 1800) },
    };
  }
}
