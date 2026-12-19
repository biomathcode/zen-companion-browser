import fs from "node:fs";
import path from "node:path";

export const CONSENT_VERSION = 1;

export interface ConsentState {
  version: number;
  decided: boolean;
  updatedAt: string | null;
  cameraConsent: boolean;
  localJournalConsent: boolean;
  telemetryOptIn: boolean;
  autoResumeOnLaunch: boolean;
}

export const DEFAULT_CONSENT_STATE: ConsentState = Object.freeze({
  version: CONSENT_VERSION,
  decided: false,
  updatedAt: null,
  cameraConsent: false,
  localJournalConsent: false,
  telemetryOptIn: false,
  autoResumeOnLaunch: false,
});

/**
 * Fail-closed persistence layer for user camera, local storage, and telemetry consent.
 * Camera and telemetry remain strictly OFF until explicitly opted in.
 */
export class ConsentStore {
  private readonly filePath: string;
  private state: ConsentState;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, "consent.json");
    this.state = this.load();
  }

  get(): ConsentState {
    return { ...this.state, autoResumeOnLaunch: false };
  }

  hasCameraConsent(): boolean {
    return this.state.decided && this.state.cameraConsent;
  }

  update(patch: Partial<Omit<ConsentState, "version" | "updatedAt">>): ConsentState {
    const next = { ...this.state, ...patch };
    this.state = {
      cameraConsent: next.cameraConsent === true,
      localJournalConsent: next.localJournalConsent === true,
      telemetryOptIn: next.cameraConsent === true && next.telemetryOptIn === true,
      autoResumeOnLaunch: false,
      version: CONSENT_VERSION,
      decided: true,
      updatedAt: new Date().toISOString(),
    };
    this.save();
    return this.get();
  }

  revokeAll(): ConsentState {
    this.state = {
      ...DEFAULT_CONSENT_STATE,
      decided: true,
      updatedAt: new Date().toISOString(),
    };
    this.save();
    return this.get();
  }

  private load(): ConsentState {
    try {
      if (!fs.existsSync(this.filePath)) return { ...DEFAULT_CONSENT_STATE };
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<ConsentState>;
      if (parsed.version !== CONSENT_VERSION) {
        // Re-prompt fail-closed if consent terms version changed.
        return { ...DEFAULT_CONSENT_STATE };
      }
      return {
        version: CONSENT_VERSION,
        decided: parsed.decided === true,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
        cameraConsent: parsed.decided === true && parsed.cameraConsent === true,
        localJournalConsent: parsed.decided === true && parsed.localJournalConsent === true,
        telemetryOptIn: parsed.decided === true && parsed.cameraConsent === true && parsed.telemetryOptIn === true,
        autoResumeOnLaunch: false,
      };
    } catch {
      return { ...DEFAULT_CONSENT_STATE };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  }
}
