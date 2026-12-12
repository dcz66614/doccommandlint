/**
 * P043 T011 — golden corpus tests.
 *
 * Runs the independent oracle (`tests/oracle/oracle.ts`) over the fixed
 * 63-file synthetic corpus and asserts the PROJECT_BOOK.md §11.2
 * acceptance thresholds:
 *
 * - Precision >= 95% and Recall >= 95% on the labelled command drift;
 * - row/column positioning correct for 100% of golden cases;
 * - unsupported syntax never misjudged as a deterministic UNKNOWN
 *   (100% of labelled complex-shell lines yield DCL-PARSE-UNSUPPORTED);
 * - distractors never extracted (0 leaks);
 * - anchor cases all correct (missing vs present vs skipped);
 * - corpus completeness: every extracted reference / unverifiable line
 *   carries a label, so hard cases cannot be hidden to inflate scores.
 *
 * The numbers are recomputed from the labels on every run; nothing here
 * hard-codes a passing score.
 */

import { describe, expect, it } from "vitest";
import { runOracle } from "../oracle/oracle.js";

describe("T011 golden corpus oracle", () => {
  it(
    "scores the fixed 63-file corpus against the golden labels",
    async () => {
      const result = await runOracle();

      // The corpus itself: 63 files, and the label counts the task card
      // requires (60 valid / 60 invalid minimum, >= 30 distractors).
      expect(result.filesScanned).toBe(63);
      expect(result.labels.references).toBeGreaterThanOrEqual(120);
      expect(result.labels.valid).toBeGreaterThanOrEqual(60);
      expect(result.labels.invalid).toBeGreaterThanOrEqual(60);
      expect(result.labels.distractors).toBeGreaterThanOrEqual(30);
      expect(result.labels.unverifiable).toBeGreaterThan(0);
      expect(result.labels.anchors).toBeGreaterThan(0);

      // The scan must have found the drifted commands (exit 1), and its
      // extracted-reference count must equal the labelled reference count
      // (completeness below pins this down label by label).
      expect(result.scanExitCode).toBe(1);
      expect(result.referencesExtracted).toBe(result.labels.references);

      // Core metrics (PROJECT_BOOK.md §11.2).
      expect(result.precision).toBeGreaterThanOrEqual(0.95);
      expect(result.recall).toBeGreaterThanOrEqual(0.95);

      // Row/column positioning: 100% of golden cases.
      expect(result.position.rate).toBe(1);

      // Unsupported syntax: 100% UNVERIFIABLE, never a deterministic
      // UNKNOWN.
      expect(result.unverifiableCheck.passed).toBe(
        result.unverifiableCheck.checked,
      );

      // Distractors: 0 leaks. Anchors: all correct.
      expect(result.distractorCheck.leaks).toBe(0);
      expect(result.anchorCheck.passed).toBe(result.anchorCheck.checked);

      // Completeness: nothing extracted without a label, nothing flagged
      // without a label.
      expect(result.completeness.unlabeledReferences).toEqual([]);
      expect(result.completeness.unlabeledUnverifiable).toEqual([]);
      expect(result.completeness.unexpectedErrorDiagnostics).toEqual([]);
      expect(result.completeness.unexpectedParseUnsupported).toEqual([]);
      expect(result.completeness.registryIncompleteDiagnostics).toEqual([]);
      expect(result.completeness.unexpectedAnchorMissing).toEqual([]);

      // No unexplained failures at all.
      expect(result.failures).toEqual([]);
      expect(result.passed).toBe(true);

      // Report the measured numbers in the test output so the log carries
      // the evidence, not just a pass/fail.
      console.log(
        `oracle: TP=${result.tp} FP=${result.fp} FN=${result.fn} ` +
          `precision=${result.precision.toFixed(4)} recall=${result.recall.toFixed(4)} ` +
          `position=${result.position.passed}/${result.position.checked} ` +
          `unsupported=${result.unverifiableCheck.passed}/${result.unverifiableCheck.checked} ` +
          `distractors=${result.distractorCheck.checked} leaks=${result.distractorCheck.leaks} ` +
          `anchors=${result.anchorCheck.passed}/${result.anchorCheck.checked}`,
      );
    },
    120_000,
  );
});
