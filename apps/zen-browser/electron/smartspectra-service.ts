import { ipcMain, type MessagePortMain, type WebContents } from "electron";
import {
  SmartSpectraSDK,
  ProcessingStatus,
  ValidationCode,
  type FrameTransformValue,
  type PixelFormatValue,
} from "@smartspectra/node-sdk";
import { SignalWindow } from "./signals";
import type { SpectraMetricsLike } from "@zen-visi/kit";
import type { ConsentStore } from "./consent-store";

const framingHints: Partial<Record<number, string>> = {
  [ValidationCode.kNoFaceFound]: "Face the camera with your whole face inside the outline.",
  [ValidationCode.kMultipleFacesFound]: "Keep just one face in view. Check for people or photos behind you.",
  [ValidationCode.kFaceNotCentered]: "Center your face in the outline.",
  [ValidationCode.kFaceTooHigh]: "Tilt the camera up slightly to center your face.",
  [ValidationCode.kFaceTooLow]: "Tilt the camera down slightly to center your face.",
  [ValidationCode.kFaceTooClose]: "Move back until your shoulders and upper chest are visible.",
  [ValidationCode.kFaceTooFar]: "Move closer while keeping your shoulders in view.",
  [ValidationCode.kFaceNotForward]: "Look straight at the camera.",
  [ValidationCode.kTooDark]: "Face a window or add a soft light in front of you.",
  [ValidationCode.kTooBright]: "Move out of direct light and reduce glare on your face.",
  [ValidationCode.kChestNotVisible]: "Sit back slightly so your upper chest and both shoulders are visible.",
  [ValidationCode.kCameraTuning]: "Stay still while the camera adjusts to the light.",
  [ValidationCode.kFrameRateTooLow]: "Close other camera apps and improve lighting to raise the frame rate.",
  [ValidationCode.kExcessiveMotion]: "Rest the device on a stable surface and keep your head still.",
};

const ATTACH_CHANNEL = "smartspectra:attach";
const MAX_FRAME_DIM = 8192;
const MAX_FRAME_BUFFER_BYTES = 256 * 1024 * 1024;
const MAX_REQUESTED_METRICS = 128;

// Process-global teardown barrier so native SmartSpectra sessions never overlap.
let sessionTeardown: Promise<void> = Promise.resolve();

function retireSession(sdk: SmartSpectraSDK | null): void {
  if (!sdk) return;
  let done: Promise<void>;
  try {
    done = sdk.destroy();
  } catch (err) {
    done = Promise.reject(err);
  }
  sessionTeardown = Promise.allSettled([sessionTeardown, done]).then(() => undefined);
}

function toArrayBufferPayload(buf: Buffer): ArrayBuffer {
  if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
    return buf.buffer as ArrayBuffer;
  }
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return ab;
}

export interface SmartSpectraServiceHooks {
  onStatus?: (status: number) => void;
  onValidation?: (code: number, timestampUs: number, hint: string) => void;
  onDecodedMetrics?: (metricsJson: SpectraMetricsLike, timestampUs: number) => void;
  onError?: (code: number, message: string, retryable: boolean) => void;
}

/**
 * Main-process SmartSpectra IPC bridge.
 *
 * Security & privacy guarantees over default `bindSmartSpectraIpc`:
 * 1. Accepts connections ONLY from the trusted Shell WebContents.
 * 2. Fails closed whenever `ConsentStore.hasCameraConsent()` is false.
 * 3. Injects `PRESAGE_API_KEY` from Main `.env` (never exposed to renderers).
 * 4. Enforces `enableTelemetry` strictly from `ConsentStore`.
 * 5. Decodes protobuf `Metrics` in Main and broadcasts plain JSON to UI views.
 */
export class SmartSpectraService {
  private readonly apiKey: string;
  private readonly consentStore: ConsentStore;
  private readonly hooks: SmartSpectraServiceHooks;

  private trustedSender: WebContents | null = null;
  private activeSdk: SmartSpectraSDK | null = null;
  private activePort: MessagePortMain | null = null;
  private attached = false;

  constructor(
    apiKey: string,
    consentStore: ConsentStore,
    hooks: SmartSpectraServiceHooks = {},
  ) {
    this.apiKey = apiKey;
    this.consentStore = consentStore;
    this.hooks = hooks;
  }

  bindToTrustedShell(shellWebContents: WebContents): void {
    this.trustedSender = shellWebContents;
    if (this.attached) return;
    this.attached = true;

    ipcMain.on(ATTACH_CHANNEL, (event) => {
      if (!this.trustedSender || event.sender !== this.trustedSender) {
        return;
      }
      const port = event.ports?.[0];
      if (!port) return;
      this.handleConnection(port);
    });
  }

  async forceStop(): Promise<void> {
    const sdk = this.activeSdk;
    this.activeSdk = null;
    this.activePort?.close();
    this.activePort = null;
    retireSession(sdk);
    this.hooks.onStatus?.(ProcessingStatus.kIdle);
  }

  async destroyAll(): Promise<void> {
    await this.forceStop();
    await sessionTeardown;
  }

  private handleConnection(port: MessagePortMain): void {
    if (this.activePort) void this.forceStop();
    this.activePort = port;
    let sdk: SmartSpectraSDK | null = null;

    const safePost = (msg: unknown) => {
      try {
        port.postMessage(msg);
      } catch {
        // Port closed.
      }
    };

    const ackOk = (replyId: number, payload: unknown = null) =>
      safePost({ kind: "ack", replyId, ok: true, payload });

    const ackFail = (replyId: number, err: unknown) => {
      const e = err as { code?: number; message?: string; retryable?: boolean };
      safePost({
        kind: "ack",
        replyId,
        ok: false,
        error: {
          code: typeof e?.code === "number" ? e.code : 0,
          message: e?.message ?? String(err),
          retryable: Boolean(e?.retryable),
        },
      });
    };

    const installCallbacks = (instance: SmartSpectraSDK) => {
      const signals = new SignalWindow();
      let ready = false;
      let chestHidden = false;
      let lastValidation = "";
      let lastSent = -Infinity;
      const current = () => this.activeSdk === instance && this.activePort === port && this.consentStore.hasCameraConsent();
      instance.on("processingStatus", (status) => {
        if (!current()) return;
        safePost({ kind: "processingStatus", status });
        this.hooks.onStatus?.(status);
      });
      instance.on("validationStatus", (code, ts, hint) => {
        if (!current()) return;
        hint = framingHints[code] ?? hint;
        const key = code + ":" + hint;
        if (key === lastValidation) return;
        lastValidation = key;
        chestHidden = code === ValidationCode.kChestNotVisible;
        ready = code === ValidationCode.kOk || chestHidden;
        if (chestHidden) signals.clearBreathing();
        if (!ready) signals.clear();
        safePost({ kind: "validationStatus", code, timestampUs: ts, hint });
        this.hooks.onValidation?.(code, ts, hint);
      });
      instance.on("metrics", (buf, ts) => {
        if (!current() || !ready || !Number.isFinite(ts)) return;
        const now = performance.now();
        try {
          signals.ingest(buf, now, ts);
          if (chestHidden) signals.clearBreathing();
        } catch {
          signals.clear();
          lastValidation = "";
          this.hooks.onValidation?.(-1, ts, "Unreadable sensor data. Retry the camera.");
          return;
        }
        if (now - lastSent >= 80) {
          lastSent = now;
          this.hooks.onDecodedMetrics?.(signals.read(now), ts);
        }
      });
      instance.on("accumulatedMetrics", (buf, ts) => {
        safePost({ kind: "accumulatedMetrics", buffer: toArrayBufferPayload(buf), timestampUs: ts });
      });
      instance.on("insight", (buf, requestId) => {
        safePost({ kind: "insight", buffer: toArrayBufferPayload(buf), requestId });
      });
      instance.on("frameSentThrough", (sent, ts) => {
        safePost({ kind: "frameSentThrough", sent, timestampUs: ts });
      });
      instance.on("error", (code, message, retryable) => {
        if (!current()) return;
        safePost({ kind: "error", code, message, retryable });
        this.hooks.onError?.(code, message, retryable);
      });
    };

    port.on("message", (event) => {
      if (port !== this.activePort) return;
      const data = event?.data as Record<string, unknown> | undefined;
      if (!data || typeof data.kind !== "string") return;

      try {
        switch (data.kind) {
          case "configure": {
            if (!this.consentStore.hasCameraConsent()) return;
            retireSession(sdk);
            const rawOpts = (data.options && typeof data.options === "object"
              ? data.options
              : {}) as Record<string, unknown>;
            const requestedMetrics = Array.isArray(rawOpts.requestedMetrics)
              ? rawOpts.requestedMetrics
                  .slice(0, MAX_REQUESTED_METRICS)
                  .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
              : undefined;

            sdk = new SmartSpectraSDK({
              apiKey: this.apiKey,
              requestedMetrics,
              enableAccumulatedOutput: Boolean(rawOpts.enableAccumulatedOutput),
              enableTelemetry: this.consentStore.get().telemetryOptIn,
            });
            this.activeSdk = sdk;
            installCallbacks(sdk);
            return;
          }

          case "start": {
            const replyId = data.replyId as number;
            if (!this.consentStore.hasCameraConsent()) {
              ackFail(replyId, new Error("Camera consent has not been granted"));
              return;
            }
            if (!this.apiKey) {
              ackFail(replyId, new Error("PRESAGE_API_KEY is missing from .env"));
              return;
            }
            if (!sdk) {
              ackFail(replyId, new Error("SmartSpectra started before configure"));
              return;
            }
            const target = sdk;
            const frameTransform = (data.frameTransform as number) | 0;
            sessionTeardown
              .then(() => {
                if (sdk !== target || this.activeSdk !== target || this.activePort !== port) {
                  ackFail(replyId, new Error("Session replaced before start completed"));
                  return;
                }
                if (!this.consentStore.hasCameraConsent()) {
                  ackFail(replyId, new Error("Camera consent revoked before start"));
                  return;
                }
                target.useCustomInput(frameTransform as FrameTransformValue);
                target.start();
                ackOk(replyId);
              })
              .catch((err) => ackFail(replyId, err));
            return;
          }

          case "stop": {
            const replyId = data.replyId as number;
            if (sdk) {
              sdk
                .stopAsync()
                .then(() => ackOk(replyId))
                .catch((err) => ackFail(replyId, err));
            } else {
              ackOk(replyId);
            }
            return;
          }

          case "reset": {
            if (sdk) sdk.reset();
            ackOk(data.replyId as number);
            return;
          }

          case "frame": {
            if (!sdk || !this.consentStore.hasCameraConsent()) return;
            const width = (data.width as number) | 0;
            const height = (data.height as number) | 0;
            const buf = data.buffer as ArrayBuffer | Uint8Array | undefined;
            if (
              width <= 0 ||
              width > MAX_FRAME_DIM ||
              height <= 0 ||
              height > MAX_FRAME_DIM ||
              !buf ||
              typeof buf.byteLength !== "number" ||
              buf.byteLength > MAX_FRAME_BUFFER_BYTES
            ) {
              return;
            }
            try {
              sdk.sendFrame(
                Buffer.from(buf as ArrayBuffer),
                width,
                height,
                (data.stride as number) | 0,
                ((data.pixelFormat as number) | 0) as PixelFormatValue,
                data.timestampUs as number,
              );
            } catch {
              // Drop transient frame ordering mismatches during start/stop churn.
            }
            return;
          }

          case "requestInsight": {
            const replyId = data.replyId as number;
            if (!sdk) throw new Error("requestInsight before configure");
            const text = typeof data.text === "string" ? data.text.slice(0, 8192) : "";
            const requestId = sdk.requestInsight(text);
            ackOk(replyId, { requestId });
            return;
          }

          case "destroy": {
            if (this.activeSdk === sdk) void this.forceStop();
            sdk = null;
            try {
              port.close();
            } catch {
              // Ignore.
            }
            return;
          }
        }
      } catch (err) {
        if (typeof data.replyId === "number") {
          ackFail(data.replyId, err);
        }
      }
    });

    port.on("close", () => {
      if (this.activePort === port) {
        this.activePort = null;
        void this.forceStop();
      }
      sdk = null;
    });

    port.start();
  }
}
