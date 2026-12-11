import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import {
  PLANNED_ROUTE_PREVIEW,
  PLANNED_ROUTE_PREVIEW_3D,
  PLANNED_ROUTE_PREVIEW_TITLE,
} from "@/domain/planned-route-preview";

const APP = join(import.meta.dirname, "../..");
const OWNER = "src/domain/planned-route-preview.ts";

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : files(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("planned route preview name", () => {
  it("reads the same in a sentence, a title, and the 3D stage", () => {
    expect(PLANNED_ROUTE_PREVIEW).toBe("planned route preview");
    expect(PLANNED_ROUTE_PREVIEW_TITLE).toBe("Planned route preview");
    expect(PLANNED_ROUTE_PREVIEW_3D).toBe("3D planned route preview");
  });

  it("is written once, in its own module", () => {
    const copies = [...files(join(APP, "src")), ...files(join(APP, "e2e"))]
      .map((file) => relative(APP, file))
      .filter((file) => file !== OWNER && !file.endsWith("planned-route-preview.test.ts"))
      .filter((file) => /planned route preview/i.test(readFileSync(join(APP, file), "utf8")));
    expect(
      copies,
      "Import PLANNED_ROUTE_PREVIEW, PLANNED_ROUTE_PREVIEW_TITLE, or PLANNED_ROUTE_PREVIEW_3D from @/domain/planned-route-preview instead of writing the name",
    ).toEqual([]);
  });
});
