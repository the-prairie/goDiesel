// What the product calls a planned route shown before anyone has done it.
// #179 renamed the "3D course preview" by hand in four files and an e2e spec;
// every label, heading, and test reads it from here instead.

/** The noun phrase inside a sentence: "Opening the planned route preview…". */
export const PLANNED_ROUTE_PREVIEW = "planned route preview";

/** The same name as a title or accessible name: "Planned route preview". */
export const PLANNED_ROUTE_PREVIEW_TITLE =
  PLANNED_ROUTE_PREVIEW.charAt(0).toUpperCase() + PLANNED_ROUTE_PREVIEW.slice(1);

/** The 3D stage's heading and accessible name: "3D planned route preview". */
export const PLANNED_ROUTE_PREVIEW_3D = `3D ${PLANNED_ROUTE_PREVIEW}`;
