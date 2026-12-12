// What the page holds for the hand-over (plan S17) while its wiring is not
// there: the drawn city at every zoom, nothing of the real one. The wiring
// (use-sketch-handover, behind the lab switch `real=1`) is not in the opening
// bundle; sketch-handover-host loads it and hands the page what it returns.

import type { HandoverState } from "@/labs/sketch/sketch-handover-state";
import type { RealSketchView } from "@/labs/sketch/sketch-real-view";

/** How long the real city takes to fade in or out. */
export const HANDOVER_FADE_MS = 700;

export interface SketchHandover {
  state: HandoverState;
  /** When each phase began, for measuring (time to first view). */
  phaseTimes: () => { phase: string; atMs: number }[];
  real: boolean;
  view: () => RealSketchView | null;
  /** The colour flood for the jump: from the current flood to `to`, over `ms`. Resolves when done. */
  flood: (from: number, to: number, ms: number) => Promise<void>;
}

/** The hand-over switched off: what use-sketch-handover returns when it is never enabled. */
export const HANDOVER_OFF: SketchHandover = { state: { phase: "drawn" }, phaseTimes: () => [{ phase: "drawn", atMs: 0 }], real: false, view: () => null, flood: () => Promise.resolve() };
