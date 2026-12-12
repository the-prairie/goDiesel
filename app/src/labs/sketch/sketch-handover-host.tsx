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
  // Draws nothing. An empty fragment, not `null`, on purpose: a chunk that uses
  // React but draws nothing makes the bundler split React from its JSX runtime
  // for the whole app (measured 2026-12-07: the initial shell grows 0.4 KiB and
  // every chunk's imports change). With this the rest of the app builds as before.
  return <></>;
}
