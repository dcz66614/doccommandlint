#!/usr/bin/env node
/**
 * P043 T011 — build the resolved golden labels from the hand-written spec.
 *
 * Reads `tests/golden/labels.spec.json` (file + exact source text + the
 * expected outcome decided by hand from the frozen registry manifests)
 * and resolves every entry to a 1-based (line, column) by searching the
 * fixture text. Writes `tests/golden/labels.json`.
 *
 * Independence: this script only reads fixture files and the spec. It
 * never imports `src/` and never runs the implementation, so the labels
 * are not derived from the code under test. The expected outcomes in the
 * spec are the truth; the oracle only compares the real scan pipeline
 * against them.
 *
 * Usage: `node tests/oracle/build-labels.mjs` (from the package root).
 * Exits non-zero when any raw text cannot be found at its occurrence.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const FIXTURES = path.join(ROOT, "tests", "fixtures");
const SPEC_PATH = path.join(ROOT, "tests", "golden", "labels.spec.json");
const OUT_PATH = path.join(ROOT, "tests", "golden", "labels.json");

/** Index of the nth (1-based) occurrence of `needle` in `text`, or -1. */
function findNth(text, needle, n) {
  let from = 0;
  for (let i = 0; i < n; i += 1) {
    const at = text.indexOf(needle, from);
    if (at === -1) return -1;
    if (i === n - 1) return at;
    from = at + needle.length;
  }
  return -1;
}

/** 1-based (line, column) of a 0-based offset in `text`. */
function lineColumn(text, offset) {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i += 1) {
    if (text[i] === "\n") {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

const spec = JSON.parse(await readFile(SPEC_PATH, "utf8"));
const cache = new Map();

async function fixtureText(rel) {
  if (!cache.has(rel)) {
    cache.set(rel, await readFile(path.join(FIXTURES, rel), "utf8"));
  }
  return cache.get(rel);
}

const resolved = {
  version: spec.version,
  generatedFrom: "labels.spec.json (hand-written) via tests/oracle/build-labels.mjs",
  references: [],
  unverifiable: [],
  distractors: [],
  anchors: [],
};

const seenRefPositions = new Set();
const errors = [];

for (const listName of ["references", "unverifiable", "distractors"]) {
  for (const entry of spec[listName] ?? []) {
    const text = await fixtureText(entry.file);
    const n = entry.occurrence ?? 1;
    const at = findNth(text, entry.raw, n);
    if (at === -1) {
      errors.push(
        `${listName}: ${entry.file} — raw not found at occurrence ${n}: ${JSON.stringify(entry.raw)}`,
      );
      continue;
    }
    const { line, column } = lineColumn(text, at);
    const out = { ...entry, line, column };
    delete out.occurrence;
    resolved[listName].push(out);
    if (listName === "references") {
      const key = `${entry.file}:${line}:${column}`;
      if (seenRefPositions.has(key)) {
        errors.push(
          `references: duplicate label position ${key} (${JSON.stringify(entry.raw)})`,
        );
      }
      seenRefPositions.add(key);
    }
  }
}

for (const entry of spec.anchors ?? []) {
  const text = await fixtureText(entry.file);
  const n = entry.occurrence ?? 1;
  // Links are matched on the full `](url)` spelling so that e.g.
  // `#configuration` never collides with `#configuration-1`.
  const at = findNth(text, `](${entry.url})`, n);
  if (at === -1) {
    errors.push(
      `anchors: ${entry.file} — link not found at occurrence ${n}: ${JSON.stringify(entry.url)}`,
    );
    continue;
  }
  const bracket = text.lastIndexOf("[", at);
  if (bracket === -1) {
    errors.push(`anchors: ${entry.file} — no '[' before ${JSON.stringify(entry.url)}`);
    continue;
  }
  const { line, column } = lineColumn(text, bracket);
  const out = { ...entry, line, column };
  delete out.occurrence;
  resolved.anchors.push(out);
}

if (errors.length > 0) {
  for (const error of errors) console.error(`ERROR: ${error}`);
  process.exit(1);
}

await writeFile(OUT_PATH, `${JSON.stringify(resolved, null, 2)}\n`, "utf8");

const counts = {
  references: resolved.references.length,
  valid: resolved.references.filter((r) => r.expected === "valid").length,
  invalid: resolved.references.filter((r) => r.expected !== "valid").length,
  unverifiable: resolved.unverifiable.length,
  distractors: resolved.distractors.length,
  anchors: resolved.anchors.length,
};
console.log(`labels.json written: ${JSON.stringify(counts)}`);
