#!/usr/bin/env node
// Keep the code names in canonical docs pointing at code that exists.
//
//   node scripts/check-doc-symbols.mjs [--root DIR]   exit 1 when a doc names a missing symbol
//
// Canonical docs are CONTEXT.md, AGENTS.md, admin-ui/README.md, and the
// Markdown under docs/agents/ and docs/architecture/. A code name is a
// backticked identifier that looks like code: camelCase, PascalCase with an
// inner capital, or snake_case/SCREAMING_CASE (for example `climbLabel`,
// `CLIMB_NOT_RECORDED`, `route.elevationGainM`, `normalize_route_status()`).
// The last dotted segment must appear in a tracked source file. When code
// renames or deletes a symbol, the doc that still names it fails here; edit
// the doc to name what the code does now.
// Words that only describe a naming convention are listed in CONVENTION_WORDS.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DOC_PATTERNS = ["CONTEXT.md", "AGENTS.md", "admin-ui/README.md", "docs/agents/*.md", "docs/architecture/*.md"];
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mjs", ".js", ".py", ".sh", ".json", ".html", ".yml", ".yaml", ".toml"]);
const SKIPPED_SOURCE_PREFIXES = ["app/public/data/", "app/src/data/generated/"];
const CONVENTION_WORDS = new Set(["camelCase", "snake_case"]);
const CODE_SPAN = /`([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)(?:\(\))?`/g;

function parseArguments(argv) {
  const options = { root: path.resolve(import.meta.dirname, "..") };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--root" && argv[index + 1]) options.root = path.resolve(argv[++index]);
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  return options;
}

function trackedFiles(root, patterns) {
  const output = execFileSync("git", ["ls-files", "-z", "--", ...patterns], { cwd: root, encoding: "utf8" });
  return output.split("\0").filter(Boolean);
}

function looksLikeCode(name) {
  return /[a-z][A-Z]/.test(name) || name.includes("_");
}

const options = parseArguments(process.argv.slice(2));
const docs = trackedFiles(options.root, DOC_PATTERNS).filter((file) => fs.existsSync(path.join(options.root, file)));
const sources = trackedFiles(options.root, ["."]).filter(
  (file) =>
    SOURCE_EXTENSIONS.has(path.extname(file)) &&
    !SKIPPED_SOURCE_PREFIXES.some((prefix) => file.startsWith(prefix)),
);
const sourceText = sources
  .map((file) => {
    const absolute = path.join(options.root, file);
    return fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : "";
  })
  .join("\n");

const missing = [];
for (const doc of docs) {
  const lines = fs.readFileSync(path.join(options.root, doc), "utf8").split("\n");
  lines.forEach((line, index) => {
    for (const match of line.matchAll(CODE_SPAN)) {
      const name = match[1].split(".").at(-1);
      if (!looksLikeCode(name) || CONVENTION_WORDS.has(name)) continue;
      if (!sourceText.includes(name)) missing.push(`${doc}:${index + 1}: \`${match[1]}\``);
    }
  });
}

if (missing.length) {
  console.error(
    `Docs name ${missing.length} code symbol(s) that no tracked source file contains:\n` +
      missing.map((entry) => `  ${entry}`).join("\n") +
      "\nEdit each doc to name what the code does now (or restore the symbol).",
  );
  process.exit(1);
}
console.log(`Doc symbols ok: ${docs.length} docs name only symbols the code contains.`);
