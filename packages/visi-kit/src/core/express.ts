// The tool a language model calls to show a feeling, and a gesture with it.
// The model gives the feeling as three numbers: pleasure, arousal and dominance.
// Plain data and one function, so it fits any platform that lets a model call
// tools. No React, no DOM, no network.
import { ACCENT_NAMES, LISTENING_ACCENTS, canAccent, type AccentName } from "./accents.ts";
import { FEELING_NAMES, type FeelingName } from "./feelings.ts";
import { PAD_POINTS, clampPad, nearestFeeling } from "./pad.ts";
import type { VisiStore } from "./state.ts";

/** What each named feeling is, in words. The tool's description gives each one with its point, as landmarks for the model. */
const MEANINGS: Record<FeelingName, string> = {
  calm: "at rest",
  warm: "fond or friendly",
  curious: "interested and wanting to know more",
  unsure: "doubtful or hesitant",
  delighted: "very pleased",
  startled: "caught by a sudden surprise",
  angry: "cross or frustrated",
  deflated: "let down or sorry",
  docile: "meek and willing",
  disdainful: "cool and unimpressed",
  neutral: "plain, with no feeling in particular",
};

/** What each gesture is, in words a model can choose by. */
const MOVES: Record<AccentName, string> = {
  "up-nod": "a lift of the head, bright or asking",
  "hard-nod": "a firm nod on the word that matters most",
  "soft-nod": "a gentle nod, agreeing or thoughtful",
  "small-beat": "a small nod on a lesser stress",
  "eye-lead": "the eyes drop and the head follows, a new thought",
  "body-lift": "a breath in before an excited word",
  reverse: "a lean to one side, a change of mind",
  gap: "a short stop before the most important word",
  hold: "stillness after a line that matters",
  take: "a start of surprise",
  shake: "a shake of the head, no or not at all",
  tilt: "a tilt of the head, a question, doubt or fondness",
  "look-away": "a look away while thinking",
  glance: "a glance to one side, this one or that one",
  "lean-in": "a lean towards the user, interest or care",
};

/** The three numbers, and what each end of each one means. */
const AXES = {
  pleasure: "How pleasant the feeling is, from -1 (unhappy) to 1 (happy).",
  arousal: "How stirred up it is, from -1 (still and slow) to 1 (alert and excited).",
  dominance: "How in command it is, from -1 (yielding, overwhelmed) to 1 (sure, in control).",
} as const;
const AXIS_NAMES = ["pleasure", "arousal", "dominance"] as const;

/** The shortest and longest a held feeling lasts, in seconds. */
const HOLD = { least: 0.3, most: 60 } as const;

export type ExpressTool = {
  name: string;
  /** Tells the model what the tool does and when to call it. */
  description: string;
  /** The input as JSON Schema. */
  schema: {
    type: "object";
    properties: {
      pleasure: { type: "number"; description: string };
      arousal: { type: "number"; description: string };
      dominance: { type: "number"; description: string };
      hold: { type: "number"; description: string };
      gesture: { type: "string"; enum: string[]; description: string };
    };
    required: ["pleasure", "arousal", "dominance"];
    additionalProperties: false;
  };
  /** Takes what the model sent and shows it. It never throws. The line it returns goes back to the model as the tool's result. */
  run: (input: unknown) => string;
};

/** The `express` tool for one visi. */
export function expressTool(visi: VisiStore): ExpressTool {
  const landmarks = FEELING_NAMES.map((name) => `${name} (${MEANINGS[name]}) at ${PAD_POINTS[name].pleasure}, ${PAD_POINTS[name].arousal}, ${PAD_POINTS[name].dominance}`).join("; ");
  const needed = `"pleasure", "arousal" and "dominance" must each be a number from -1 to 1.`;
  const gestures = [...ACCENT_NAMES];
  const listening = `While listening, choose from ${LISTENING_ACCENTS.join(", ")}.`;
  const moves = gestures.map((name) => `${name} (${MOVES[name]})`).join(", ");
  const gestured = (value: unknown): value is AccentName => (gestures as string[]).includes(value as string);

  return {
    name: "express",
    description: `Shows how you feel on your face in the interface, and a gesture with it if you give one. The user sees it at once. Call it when your feeling changes. Keep writing your reply as usual. You give the feeling as three numbers, each from -1 to 1: pleasure, arousal and dominance, in that order. These feelings sit at these points, and a point between them shows a blend: ${landmarks}.`,
    schema: {
      type: "object",
      properties: {
        pleasure: { type: "number", description: AXES.pleasure },
        arousal: { type: "number", description: AXES.arousal },
        dominance: { type: "number", description: AXES.dominance },
        hold: { type: "number", description: `Seconds to show it before the face returns to its resting mood, from ${HOLD.least} to ${HOLD.most}. Leave it out to keep the feeling until the next call.` },
        gesture: { type: "string", enum: gestures, description: `One small movement made now. While speaking, choose any gesture. ${listening} Leave it out in other activities, in ball form or for no gesture. The gestures are ${moves}.` },
      },
      required: ["pleasure", "arousal", "dominance"],
      additionalProperties: false,
    },
    run(input) {
      // A model can send anything: a string of JSON, a number as text, a missing field.
      let sent: unknown = input;
      if (typeof sent === "string") {
        try {
          sent = JSON.parse(sent);
        } catch {
          sent = null;
        }
      }
      const fields = sent && typeof sent === "object" ? (sent as Record<string, unknown>) : {};
      const given = AXIS_NAMES.map((axis) => (typeof fields[axis] === "string" && fields[axis].trim() !== "" ? Number(fields[axis]) : fields[axis]));
      if (!given.every((value): value is number => typeof value === "number" && Number.isFinite(value))) return `No feeling was shown. ${needed}`;
      // A number past either end is brought back to it.
      const feeling = clampPad({ pleasure: given[0], arousal: given[1], dominance: given[2] });
      const asked = typeof fields.hold === "string" ? Number(fields.hold) : fields.hold;
      const hold = typeof asked === "number" && Number.isFinite(asked) ? Math.min(HOLD.most, Math.max(HOLD.least, asked)) : undefined;
      try {
        visi.feel(feeling, hold === undefined ? undefined : { hold });
      } catch {
        return "No feeling was shown. The face could not be changed.";
      }
      const at = `pleasure ${feeling.pleasure}, arousal ${feeling.arousal}, dominance ${feeling.dominance}, nearest to ${nearestFeeling(feeling)}`;
      const showing = hold === undefined ? `Showing ${at}.` : `Showing ${at}, for ${hold} seconds.`;
      // A gesture is extra. A wrong one leaves the feeling shown.
      if (fields.gesture === undefined || fields.gesture === null || fields.gesture === "") return showing;
      const gesture = typeof fields.gesture === "string" ? fields.gesture.trim().toLowerCase().replace(/[\s_]+/g, "-") : fields.gesture;
      if (!gestured(gesture)) {
        const available = visi.state.activity === "listening" ? LISTENING_ACCENTS : gestures;
        return `${showing} No gesture was made. "gesture" must be one of ${available.join(", ")}.`;
      }
      if (visi.state.form !== "figure") return `${showing} No gesture was made. The ball cannot gesture.`;
      if (!canAccent(visi.state.activity, gesture)) {
        const why = visi.state.activity === "listening" ? listening : "Gestures show only while speaking or listening.";
        return `${showing} No gesture was made. ${why}`;
      }
      try {
        visi.accent(gesture);
      } catch {
        return `${showing} No gesture was made.`;
      }
      return `${showing} Made the gesture ${gesture}.`;
    },
  };
}
