import "dotenv/config";
import { SmartSpectraSDK, CameraSelection, MetricType, ValidationCode } from "@smartspectra/node-sdk";
import { presage } from "@smartspectra/node-sdk/messages";
import { SpectraAffectBridge } from "@zen-visi/kit";

if (!process.argv.includes("--use-camera")) {
  console.error("Pass --use-camera to run a 60-second live camera check.");
  process.exit(1);
}
const apiKey = process.env.PRESAGE_API_KEY?.trim() || process.env.SMARTSPECTRA_API_KEY?.trim();
if (!apiKey) throw new Error("Missing PRESAGE_API_KEY");
const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [MetricType.PULSE_RATE, MetricType.BREATHING_RATE, MetricType.CHEST_BREATHING, MetricType.ABDOMEN_BREATHING],
  enableTelemetry: false,
});
const bridge = new SpectraAffectBridge();
const counts = { packets: 0, pulse: 0, breathing: 0, validPulse: 0, validBreathing: 0 };
let validation;
let finish;
const complete = new Promise(resolve => { finish = resolve; });
sdk.on("validationStatus", (code, ts, hint) => {
  if (validation !== code) console.log("Validation", code, hint);
  validation = code;
});
sdk.on("error", code => console.error("SDK error", code));
sdk.on("metrics", bytes => {
  counts.packets++;
  const m = presage.smartspectra.Metrics.decode(bytes);
  const snapshot = bridge.ingest(m);
  if (m.cardio?.pulseRate.length) counts.pulse++;
  if (m.breathing?.rate.length) counts.breathing++;
  if ((validation === ValidationCode.kOk || validation === ValidationCode.kChestNotVisible) && snapshot.pulseRateBpm != null) counts.validPulse++;
  if (validation === ValidationCode.kOk && snapshot.breathingRateBpm != null) counts.validBreathing++;
  if (counts.validPulse && counts.validBreathing) finish();
});
try {
  sdk.useCamera(CameraSelection.default);
  sdk.start();
  const timer = setTimeout(finish, 60000);
  await complete;
  clearTimeout(timer);
  console.log(counts);
} finally {
  await sdk.destroy();
  if (!counts.validPulse || !counts.validBreathing) process.exitCode = 1;
}
