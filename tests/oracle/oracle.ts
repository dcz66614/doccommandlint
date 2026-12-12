/**
 * P043 T011 — independent oracle.
 *
 * Compares the real scan pipeline against the hand-written golden labels
 * (`tests/golden/labels.json`, resolved from `labels.spec.json` by
 * `tests/oracle/build-labels.mjs`, which never imports `src/`).
 *
 * Independence: the expected outcomes live only in the labels. This module
 * never re-implements the comparator or the extractor to produce expected
 * values — it runs the real pipeline (`runScan` + `extractDocument`) to get
 * the *actual* values and compares them, label by label, with plain
 * lookups on (file, line, column). Nothing here is copied from
 * `src/compare/` or `src/docs/extract.ts` as a source of truth.
 *
 * Metric definitions (PROJECT_BOOK.md §11.2):
 *
 * - Positive class = a labelled *invalid* reference (drifted command).
 *   TP = invalid reference flagged with exactly the expected confirmed
 *   UNKNOWN diagnostic (DCL-CMD-UNKNOWN / DCL-OPTION-UNKNOWN /
 *   DCL-SLASH-UNKNOWN). FN = invalid reference without that diagnostic.
 *   FP = a confirmed UNKNOWN diagnostic on a labelled *valid* reference,
 *   or any confirmed UNKNOWN diagnostic at a position no invalid label
 *   covers.
 * - Precision = TP / (TP + FP); Recall = TP / (TP + FN).
 * - UNVERIFIABLE samples, distractors and anchors are excluded from
 *   Precision/Recall and checked separately (they must be 100% /
 *   0 leaks); labelling samples UNVERIFIABLE to inflate the score is
 *   impossible here because every UNVERIFIABLE item must carry a label
 *   and every extracted reference must carry one too (see the
 *   completeness checks below).
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runScan } from "../../src/cli/scan.js";
import { extractDocument } from "../../src/docs/extract.js";
import type {
  Diagnostic,
  TargetConfig,
} from "../../src/core/types.js";

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

export interface GoldenReferenceLabel {
  file: string;
  line: number;
  column: number;
  raw: string;
  expected: "valid" | "unknown-command" | "unknown-option" | "unknown-slash";
}

export interface GoldenUnverifiableLabel {
  file: string;
  line: number;
  column: number;
  raw: string;
  expected: "unverifiable";
}

export interface GoldenDistractorLabel {
  file: string;
  line: number;
  column: number;
  raw: string;
  expected: "not-extracted";
}

export interface GoldenAnchorLabel {
  file: string;
  line: number;
  column: number;
  url: string;
  expected: "anchor-ok" | "anchor-missing" | "anchor-skipped";
}

export interface GoldenLabels {
  version: number;
  references: GoldenReferenceLabel[];
  unverifiable: GoldenUnverifiableLabel[];
  distractors: GoldenDistractorLabel[];
  anchors: GoldenAnchorLabel[];
}

/* ------------------------------------------------------------------ */
/* Result                                                              */
/* ------------------------------------------------------------------ */

export interface OracleResult {
  filesScanned: number;
  referencesExtracted: number;
  scanExitCode: number;
  labels: {
    references: number;
    valid: number;
    invalid: number;
    unverifiable: number;
    distractors: number;
    anchors: number;
  };
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  position: { checked: number; passed: number; rate: number };
  unverifiableCheck: { checked: number; passed: number };
  distractorCheck: { checked: number; leaks: number };
  anchorCheck: { checked: number; passed: number };
  completeness: {
    unlabeledReferences: string[];
    unlabeledUnverifiable: string[];
    unexpectedErrorDiagnostics: string[];
    unexpectedParseUnsupported: string[];
    registryIncompleteDiagnostics: string[];
    unexpectedAnchorMissing: string[];
  };
  /** Human-readable failure lines (capped). */
  failures: string[];
  thresholds: {
    precision: boolean;
    recall: boolean;
    position: boolean;
    unsupported: boolean;
    anchors: boolean;
    distractors: boolean;
    completeness: boolean;
  };
  passed: boolean;
}

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const ERROR_RULES = new Set([
  "DCL-CMD-UNKNOWN",
  "DCL-OPTION-UNKNOWN",
  "DCL-SLASH-UNKNOWN",
]);

const EXPECTED_RULE: Record<string, string> = {
  "unknown-command": "DCL-CMD-UNKNOWN",
  "unknown-option": "DCL-OPTION-UNKNOWN",
  "unknown-slash": "DCL-SLASH-UNKNOWN",
};

const PRECISION_THRESHOLD = 0.95;
const RECALL_THRESHOLD = 0.95;

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

const ORACLE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(ORACLE_DIR, "../..");
const FIXTURES_DIR = path.join(PACKAGE_ROOT, "tests", "fixtures");
const LABELS_PATH = path.join(PACKAGE_ROOT, "tests", "golden", "labels.json");
const CONFIG_PATH = "corpus.config.json";

function posKey(file: string, line: number, column: number): string {
  return `${file}:${line}:${column}`;
}

function lineKey(file: string, line: number): string {
  return `${file}:${line}`;
}

function describeDiagnostic(d: Diagnostic): string {
  return `${d.ruleId} ${d.file}:${d.line}:${d.column} ${JSON.stringify(d.reference)} (${d.confidence})`;
}

/**
 * Run the full corpus scan and score it against the golden labels.
 * Pure comparison: expected values come only from `labels.json`.
 */
export async function runOracle(): Promise<OracleResult> {
  const labels = JSON.parse(
    await readFile(LABELS_PATH, "utf8"),
  ) as GoldenLabels;
  const config = JSON.parse(
    await readFile(path.join(FIXTURES_DIR, CONFIG_PATH), "utf8"),
  ) as { targets: TargetConfig[] };

  const { report, exitCode } = await runScan({
    cwd: FIXTURES_DIR,
    configPath: CONFIG_PATH,
    paths: [],
    formats: ["json"],
  });

  // Actual extracted references + unverifiable lines, per fixture file.
  const actualRefs = new Map<string, { raw: string }>();
  const actualUnverifiable = new Map<string, { raw: string }>();
  const fixtureFiles = [
    ...new Set([
      ...labels.references.map((l) => l.file),
      ...labels.unverifiable.map((l) => l.file),
      ...labels.distractors.map((l) => l.file),
      ...labels.anchors.map((l) => l.file),
    ]),
  ];
  for (const rel of fixtureFiles) {
    const text = await readFile(path.join(FIXTURES_DIR, rel), "utf8");
    const result = extractDocument(text, rel, config.targets);
    for (const ref of result.references) {
      actualRefs.set(posKey(ref.file, ref.line, ref.column), {
        raw: ref.raw,
      });
    }
    for (const item of result.unverifiable) {
      actualUnverifiable.set(posKey(item.file, item.line, item.column), {
        raw: item.raw,
      });
    }
  }

  const diagnostics = report.diagnostics;
  const diagsByPos = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    const key = posKey(d.file, d.line, d.column);
    const list = diagsByPos.get(key) ?? [];
    list.push(d);
    diagsByPos.set(key, list);
  }

  const failures: string[] = [];
  const fail = (message: string): void => {
    if (failures.length < 60) failures.push(message);
  };

  /* ------------------------------------------------ references ---- */
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let positionPassed = 0;
  const validCount = labels.references.filter(
    (l) => l.expected === "valid",
  ).length;
  const invalidCount = labels.references.length - validCount;

  for (const label of labels.references) {
    const key = posKey(label.file, label.line, label.column);
    const actual = actualRefs.get(key);
    if (actual === undefined) {
      fail(
        `position: no extracted reference at ${key} for labelled ${JSON.stringify(label.raw)} (expected ${label.expected})`,
      );
      if (label.expected !== "valid") fn += 1;
      continue;
    }
    if (actual.raw !== label.raw) {
      fail(
        `position: raw mismatch at ${key}: extracted ${JSON.stringify(actual.raw)}, labelled ${JSON.stringify(label.raw)}`,
      );
      if (label.expected !== "valid") fn += 1;
      continue;
    }
    positionPassed += 1;

    const atPos = diagsByPos.get(key) ?? [];
    const errorDiags = atPos.filter((d) => ERROR_RULES.has(d.ruleId));
    if (label.expected === "valid") {
      if (errorDiags.length > 0) {
        fp += errorDiags.length;
        for (const d of errorDiags) {
          fail(`FP: valid reference flagged at ${key}: ${describeDiagnostic(d)}`);
        }
      }
    } else {
      const expectedRule = EXPECTED_RULE[label.expected] as string;
      const hit = errorDiags.filter(
        (d) => d.ruleId === expectedRule && d.confidence === "confirmed",
      );
      if (hit.length === 1 && errorDiags.length === 1) {
        tp += 1;
      } else if (hit.length === 0) {
        fn += 1;
        fail(
          `FN: invalid reference at ${key} (${JSON.stringify(label.raw)}) has no ${expectedRule} diagnostic; got: ${errorDiags.map(describeDiagnostic).join("; ") || "none"}`,
        );
      } else {
        // Right rule present but the wrong number of error diagnostics.
        fn += 1;
        fail(
          `FN: invalid reference at ${key} (${JSON.stringify(label.raw)}) expected exactly one ${expectedRule} diagnostic, got ${errorDiags.length}: ${errorDiags.map(describeDiagnostic).join("; ")}`,
        );
      }
    }
  }

  /* ---------------------------------------------- unverifiable ---- */
  let unverifiablePassed = 0;
  for (const label of labels.unverifiable) {
    const key = posKey(label.file, label.line, label.column);
    const actual = actualUnverifiable.get(key);
    if (actual === undefined) {
      fail(
        `unsupported: no unverifiable line at ${key} for labelled ${JSON.stringify(label.raw)}`,
      );
      continue;
    }
    if (actual.raw !== label.raw) {
      fail(
        `unsupported: raw mismatch at ${key}: got ${JSON.stringify(actual.raw)}, labelled ${JSON.stringify(label.raw)}`,
      );
      continue;
    }
    const atPos = diagsByPos.get(key) ?? [];
    const unsupported = atPos.filter(
      (d) =>
        d.ruleId === "DCL-PARSE-UNSUPPORTED" &&
        d.confidence === "unverifiable",
    );
    const errorDiags = atPos.filter((d) => ERROR_RULES.has(d.ruleId));
    if (unsupported.length === 1 && errorDiags.length === 0) {
      unverifiablePassed += 1;
    } else {
      fail(
        `unsupported: ${key} (${JSON.stringify(label.raw)}) expected exactly one DCL-PARSE-UNSUPPORTED/unverifiable and no error diagnostic; got: ${atPos.map(describeDiagnostic).join("; ") || "none"}`,
      );
    }
  }

  /* ------------------------------------------------- distractors ---- */
  let distractorLeaks = 0;
  for (const label of labels.distractors) {
    const key = lineKey(label.file, label.line);
    const refOnLine = [...actualRefs.keys()].some((k) =>
      k.startsWith(`${key}:`),
    );
    const unvOnLine = [...actualUnverifiable.keys()].some((k) =>
      k.startsWith(`${key}:`),
    );
    const diagOnLine = diagnostics.some(
      (d) => d.file === label.file && d.line === label.line,
    );
    if (refOnLine || unvOnLine || diagOnLine) {
      distractorLeaks += 1;
      fail(
        `distractor leak: ${key} (${JSON.stringify(label.raw)}) produced a reference/diagnostic but must not be extracted`,
      );
    }
  }

  /* ------------------------------------------------------ anchors ---- */
  let anchorPassed = 0;
  for (const label of labels.anchors) {
    const hit = diagnostics.filter(
      (d) =>
        d.ruleId === "DCL-ANCHOR-MISSING" &&
        d.file === label.file &&
        d.line === label.line &&
        d.reference === label.url,
    );
    if (label.expected === "anchor-missing") {
      if (hit.length === 1) anchorPassed += 1;
      else {
        fail(
          `anchor: ${label.file}:${label.line} ${JSON.stringify(label.url)} expected one DCL-ANCHOR-MISSING, got ${hit.length}`,
        );
      }
    } else {
      if (hit.length === 0) anchorPassed += 1;
      else {
        fail(
          `anchor: ${label.file}:${label.line} ${JSON.stringify(label.url)} expected no DCL-ANCHOR-MISSING (${label.expected}), got ${hit.length}`,
        );
      }
    }
  }

  /* --------------------------------------------------- completeness ---- */
  const labelPositions = new Set(
    labels.references.map((l) => posKey(l.file, l.line, l.column)),
  );
  const unlabeledReferences: string[] = [];
  for (const [key, actual] of actualRefs) {
    if (!labelPositions.has(key)) {
      unlabeledReferences.push(`${key} ${JSON.stringify(actual.raw)}`);
    }
  }
  const unvLabelPositions = new Set(
    labels.unverifiable.map((l) => posKey(l.file, l.line, l.column)),
  );
  const unlabeledUnverifiable: string[] = [];
  for (const [key, actual] of actualUnverifiable) {
    if (!unvLabelPositions.has(key)) {
      unlabeledUnverifiable.push(`${key} ${JSON.stringify(actual.raw)}`);
    }
  }
  const invalidPositions = new Set(
    labels.references
      .filter((l) => l.expected !== "valid")
      .map((l) => posKey(l.file, l.line, l.column)),
  );
  const unexpectedErrorDiagnostics: string[] = [];
  for (const d of diagnostics) {
    if (!ERROR_RULES.has(d.ruleId)) continue;
    if (!invalidPositions.has(posKey(d.file, d.line, d.column))) {
      unexpectedErrorDiagnostics.push(describeDiagnostic(d));
    }
  }
  const unexpectedParseUnsupported: string[] = [];
  for (const d of diagnostics) {
    if (d.ruleId !== "DCL-PARSE-UNSUPPORTED") continue;
    if (!unvLabelPositions.has(posKey(d.file, d.line, d.column))) {
      unexpectedParseUnsupported.push(describeDiagnostic(d));
    }
  }
  const registryIncompleteDiagnostics = diagnostics
    .filter((d) => d.ruleId === "DCL-REGISTRY-INCOMPLETE")
    .map(describeDiagnostic);
  const anchorMissingPositions = new Set(
    labels.anchors
      .filter((l) => l.expected === "anchor-missing")
      .map((l) => `${l.file}:${l.line}:${l.url}`),
  );
  const unexpectedAnchorMissing: string[] = [];
  for (const d of diagnostics) {
    if (d.ruleId !== "DCL-ANCHOR-MISSING") continue;
    if (
      !anchorMissingPositions.has(`${d.file}:${d.line}:${d.reference}`)
    ) {
      unexpectedAnchorMissing.push(describeDiagnostic(d));
    }
  }
  for (const item of unlabeledReferences) {
    fail(`completeness: extracted reference has no label: ${item}`);
  }
  for (const item of unlabeledUnverifiable) {
    fail(`completeness: unverifiable line has no label: ${item}`);
  }
  for (const item of unexpectedErrorDiagnostics) {
    fail(`completeness: unexpected error diagnostic: ${item}`);
  }
  for (const item of unexpectedParseUnsupported) {
    fail(`completeness: unexpected DCL-PARSE-UNSUPPORTED: ${item}`);
  }
  for (const item of registryIncompleteDiagnostics) {
    fail(`completeness: unexpected DCL-REGISTRY-INCOMPLETE: ${item}`);
  }
  for (const item of unexpectedAnchorMissing) {
    fail(`completeness: unexpected DCL-ANCHOR-MISSING: ${item}`);
  }

  /* -------------------------------------------------------- metrics ---- */
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const positionRate =
    labels.references.length === 0
      ? 1
      : positionPassed / labels.references.length;

  const thresholds = {
    precision: precision >= PRECISION_THRESHOLD,
    recall: recall >= RECALL_THRESHOLD,
    position: positionRate === 1,
    unsupported:
      labels.unverifiable.length > 0 &&
      unverifiablePassed === labels.unverifiable.length,
    anchors:
      labels.anchors.length > 0 &&
      anchorPassed === labels.anchors.length,
    distractors: distractorLeaks === 0,
    completeness:
      unlabeledReferences.length === 0 &&
      unlabeledUnverifiable.length === 0 &&
      unexpectedErrorDiagnostics.length === 0 &&
      unexpectedParseUnsupported.length === 0 &&
      registryIncompleteDiagnostics.length === 0 &&
      unexpectedAnchorMissing.length === 0,
  };
  const passed = Object.values(thresholds).every(Boolean);

  return {
    filesScanned: report.filesScanned,
    referencesExtracted: report.referencesExtracted,
    scanExitCode: exitCode,
    labels: {
      references: labels.references.length,
      valid: validCount,
      invalid: invalidCount,
      unverifiable: labels.unverifiable.length,
      distractors: labels.distractors.length,
      anchors: labels.anchors.length,
    },
    tp,
    fp,
    fn,
    precision,
    recall,
    position: {
      checked: labels.references.length,
      passed: positionPassed,
      rate: positionRate,
    },
    unverifiableCheck: {
      checked: labels.unverifiable.length,
      passed: unverifiablePassed,
    },
    distractorCheck: { checked: labels.distractors.length, leaks: distractorLeaks },
    anchorCheck: { checked: labels.anchors.length, passed: anchorPassed },
    completeness: {
      unlabeledReferences,
      unlabeledUnverifiable,
      unexpectedErrorDiagnostics,
      unexpectedParseUnsupported,
      registryIncompleteDiagnostics,
      unexpectedAnchorMissing,
    },
    failures,
    thresholds,
    passed,
  };
}
