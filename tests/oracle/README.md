# P043 T011 — oracle

## What the oracle is

`oracle.ts` scores the real scan pipeline against the hand-written golden
labels in `tests/golden/labels.json`. The labels are the only source of
expected values: they were written by hand from the frozen registry
manifests (`tests/fixtures/registries/*.registry.json`) and resolved to
line/column positions by `build-labels.mjs`, which only searches fixture
text and never imports `src/`.

The oracle itself never re-implements the extractor or the comparator to
produce expected values. It runs the real pipeline (`runScan` from
`src/cli/scan.ts` plus `extractDocument` for the extracted references)
and compares actuals to labels with plain `(file, line, column)` lookups.

## Metric definitions (PROJECT_BOOK.md §11.2)

- Positive class = a labelled **invalid** reference (drifted command).
  - TP: invalid reference flagged with exactly the expected confirmed
    UNKNOWN diagnostic (`DCL-CMD-UNKNOWN` / `DCL-OPTION-UNKNOWN` /
    `DCL-SLASH-UNKNOWN`).
  - FN: invalid reference without that diagnostic.
  - FP: a confirmed UNKNOWN diagnostic on a labelled **valid** reference,
    or at a position no invalid label covers.
  - Precision = TP / (TP + FP); Recall = TP / (TP + FN).
- UNVERIFIABLE samples, distractors and anchors are **excluded** from
  Precision/Recall and checked separately:
  - unsupported syntax: every labelled complex-shell line must yield
    exactly one `DCL-PARSE-UNSUPPORTED` (`unverifiable`) diagnostic and
    no error diagnostic (100% required);
  - distractors: no reference, unverifiable line or diagnostic may appear
    on a labelled distractor line (0 leaks);
  - anchors: labelled missing fragments must yield `DCL-ANCHOR-MISSING`,
    labelled present/skipped fragments must not (all 16 checked).
- Completeness (anti-gaming): every extracted reference and every
  unverifiable line must carry a label, every error diagnostic must sit
  on a labelled invalid reference, and no `DCL-REGISTRY-INCOMPLETE`
  diagnostic may appear at all (both registries are `complete`). A
  corpus that hid hard cases by leaving them unlabelled would fail here
  instead of silently scoring higher.

## Files

- `oracle.ts` — the scoring module (imported by the golden test).
- `run-oracle.ts` — standalone runner: `npx tsx tests/oracle/run-oracle.ts`
  prints the full result JSON and exits 0 only when every threshold passes.
- `build-labels.mjs` — resolves `tests/golden/labels.spec.json` (hand-written)
  to `tests/golden/labels.json` by pure text search; no `src/` imports.
- `build-corpus-manifest.mjs` — writes `tests/golden/CORPUS.md`: every
  fixture with its SHA-256 plus the corpus hash.
