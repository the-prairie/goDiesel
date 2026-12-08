// The hand-over's wiring as a part of the page that loads on its own, only
// with the lab switch `real=1`, so the opening bundle does not carry it. It
// runs the hook and hands the page what the hook returns.

import { useLayoutEffect } from "react";

import type { SketchHandover } from "@/labs/sketch/sketch-handover-off";
import { useSketchHandover } from "@/labs/sketch/use-sketch-handover";

type Inputs = Parameters<typeof useSketchHandover>[0];

export default function SketchHandoverHost({ onHandover, ...inputs }: Inputs & { onHandover: (handover: SketchHandover) => void }) {
  const handover = useSketchHandover(inputs);
  // Before the browser paints, so the page never shows a frame with the hand-over one step behind.
  useLayoutEffect(() => onHandover(handover), [handover.state, handover.flood, onHandover]);
  return null;
}
