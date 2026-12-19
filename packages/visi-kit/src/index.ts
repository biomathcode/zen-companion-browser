import { VisiAvatarElement } from "./elements/visi-avatar.ts";
import { VisiFeelingsGraphElement } from "./elements/visi-feelings-graph.ts";

export { ACCENT_NAMES, LISTENING_ACCENTS, type AccentName } from "./core/accents.ts";
export { ACTIVITY_NAMES, type Activity } from "./core/activities.ts";
export { expressTool, type ExpressTool } from "./core/express.ts";
export { FEELINGS, FEELING_NAMES, type Feeling, type FeelingName } from "./core/feelings.ts";
export { PAD_POINTS, clampPad, nearestFeeling, padFor, sharesAt } from "./core/pad.ts";
export { BODIES, BODY_NAMES, type BodyName } from "./core/parts/bodies.ts";
export { FIGURES, FIGURE_NAMES, type FigureName } from "./core/parts/figure.ts";
export { HEADS, HEAD_NAMES, type HeadName } from "./core/parts/heads.ts";
export { mount, type MountOptions, type Mounted } from "./core/render.ts";
export {
  createVisi,
  type AccentSettings,
  type Form,
  type Preset,
  type VisiOptions,
  type VisiState,
  type VisiStore,
} from "./core/state.ts";
export type { Pad, Rgb, Size, Vec } from "./core/types.ts";
export {
  AffectHistory,
  SpectraAffectBridge,
  SpectraExpressionType,
  type AffectBridgeOptions,
  type AffectSnapshot,
  type DetectionStatusLike,
  type ExpressionLike,
  type ExpressionScoreLike,
  type HrvLike,
  type MeasurementLike,
  type SpectraMetricsLike,
} from "./spectra/affect-bridge.ts";
export { VisiAvatarElement } from "./elements/visi-avatar.ts";
export { VisiFeelingsGraphElement } from "./elements/visi-feelings-graph.ts";

/**
 * Registers `<visi-avatar>` and `<visi-feelings-graph>` Custom Elements idempotently.
 */
export function registerVisiElements(): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("visi-avatar")) {
    customElements.define("visi-avatar", VisiAvatarElement);
  }
  if (!customElements.get("visi-feelings-graph")) {
    customElements.define("visi-feelings-graph", VisiFeelingsGraphElement);
  }
}

export { RollingTrend } from "./spectra/trend.ts";
