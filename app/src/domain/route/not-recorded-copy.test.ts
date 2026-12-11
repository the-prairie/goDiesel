import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { CLIMB_NOT_RECORDED, climbMetric, NOT_RECORDED, recordedOr } from "@/domain/route";

const SRC = join(import.meta.dirname, "../..");
const OWNER = "domain/route/contract.ts";
// The unknown-value copy as a whole string literal (any quote style) or as JSX text.
const DUPLICATE_COPY = /(["'`])(?:climb )?not recorded\1|>\s*(?:climb )?not recorded\s*</gi;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("unknown-value copy", () => {
  it("formats a recorded value and says Not recorded for an unknown one", () => {
    expect(recordedOr(12.4, (value) => `${Math.round(value)} m / km`)).toBe("12 m / km");
    expect(recordedOr(null, (value) => `${value} m`)).toBe(NOT_RECORDED);
    expect(climbMetric({ elevationGainM: 1240 })).toBe(`${(1240).toLocaleString()} m`);
    expect(climbMetric({ elevationGainM: null })).toBe("Not recorded");
  });

  it("is written once, in the route contract", () => {
    const duplicates = sourceFiles(SRC).flatMap((file) => {
      const path = relative(SRC, file);
      if (path === OWNER) return [];
      return [...readFileSync(file, "utf8").matchAll(DUPLICATE_COPY)].map(
        (match) => `${path}: ${match[0]}`,
      );
    });
    expect(
      duplicates,
      `Use NOT_RECORDED, recordedOr(), climbMetric(), CLIMB_NOT_RECORDED, or climbLabel() from @/domain/route instead of writing the copy again`,
    ).toEqual([]);
    expect(CLIMB_NOT_RECORDED).toBe("Climb not recorded");
  });
});
