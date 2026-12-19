import { describe, expect, it } from "vitest";
import {
  AffectHistory,
  PAD_POINTS,
  SpectraAffectBridge,
  SpectraExpressionType,
  createVisi,
  nearestFeeling,
  sharesAt,
} from "../src/index.ts";

describe("@zen-visi/kit core & SpectraAffectBridge", () => {
  it("computes exact PAD shares at named feeling points", () => {
    const shares = sharesAt(PAD_POINTS.calm);
    expect(shares.calm).toBe(1);
    expect(shares.angry).toBe(0);
    expect(nearestFeeling(PAD_POINTS.warm)).toBe("warm");
  });

  it("creates VisiStore without React or DOM", () => {
    const store = createVisi({ figure: "lantern", restingMood: "calm" });
    expect(store.state.head).toBe("pebble");
    expect(store.state.body).toBe("column");
    store.listen();
    expect(store.state.activity).toBe("listening");
    store.feel("warm", { hold: 2 });
    expect(store.state.feeling?.pleasure).toBeCloseTo(PAD_POINTS.warm.pleasure, 5);
  });

  it("maps calm breathing, low pulse, and happy expression toward warm/calm PAD", () => {
    const bridge = new SpectraAffectBridge({ smoothingAlpha: 1 });
    const snapshot = bridge.ingest({
      breathing: {
        rate: [{ value: 8, confidence: 82, stable: true }],
        upperTrace: [{ value: -0.5 }, { value: 0.7 }],
      },
      cardio: {
        pulseRate: [{ value: 60, confidence: 78, stable: true }],
        hrv: [{ rmssd: 65, baevsky: 70, confidence: 75, stable: true }],
      },
      face: {
        expression: [
          {
            stable: true,
            scores: [
              { type: SpectraExpressionType.HAPPY, confidence: 80 },
              { type: SpectraExpressionType.NEUTRAL, confidence: 20 },
            ],
          },
        ],
        talking: [{ detected: false }],
        blinking: [{ detected: false }],
      },
    });

    expect(snapshot.pad.pleasure).toBeGreaterThan(0.4);
    expect(snapshot.pad.arousal).toBeLessThan(0.2);
    expect(["calm", "warm", "docile", "delighted"]).toContain(snapshot.nearestFeeling);
    expect(snapshot.pulseRateBpm).toBe(60);
    expect(snapshot.breathingRateBpm).toBe(8);
    expect(snapshot.signalQuality).toBe(1);
  });

  it("detects speech transition and triggers listening + soft-nod", () => {
    const bridge = new SpectraAffectBridge({ smoothingAlpha: 0.5 });
    const s1 = bridge.ingest(
      {
        face: { talking: [{ detected: true }] },
      },
      10_000,
    );
    expect(s1.recommendedActivity).toBe("listening");
    expect(s1.recommendedAccent).toBe("soft-nod");

    const s2 = bridge.ingest(
      {
        face: { talking: [{ detected: false }] },
      },
      13_000,
    );
    expect(s2.recommendedActivity).toBe("idle");
    expect(s2.recommendedAccent).toBe("tilt");
  });

  it("bounds AffectHistory to maxPoints", () => {
    const bridge = new SpectraAffectBridge();
    const history = new AffectHistory(3);
    for (let i = 0; i < 6; i++) {
      history.push(bridge.ingest({}, i * 1000));
    }
    expect(history.all().length).toBe(3);
    expect(history.all()[0].timestampMs).toBe(3000);
  });
});
