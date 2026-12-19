import 'dotenv/config';
import {
  SmartSpectraSDK,
  breathingMetrics,
  cardioMetrics,
  faceMetrics,
  edaMetrics,
  setMetricsClass,
} from '@smartspectra/node-sdk';
import { presage } from '@smartspectra/node-sdk/messages';

const apiKey = process.env.PRESAGE_API_KEY;
console.log('[smoke] PRESAGE_API_KEY present:', Boolean(apiKey && apiKey.length > 0));
console.log('[smoke] SmartSpectraSDK version:', SmartSpectraSDK.version);

try {
  const cameras = SmartSpectraSDK.availableCameras();
  console.log('[smoke] Available cameras:', JSON.stringify(cameras));
} catch (err) {
  console.warn('[smoke] availableCameras() warning:', err?.message ?? err);
}

setMetricsClass(presage.smartspectra.Metrics);

const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics, ...faceMetrics, ...edaMetrics],
  enableTelemetry: false,
});

try {
  const readiness = await sdk.checkDeviceReadiness();
  console.log('[smoke] Device readiness:', JSON.stringify(readiness));
} catch (err) {
  console.error('[smoke] checkDeviceReadiness() failed:', err?.message ?? err);
  process.exitCode = 1;
} finally {
  await sdk.destroy();
}
