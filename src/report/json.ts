/**
 * P043 DocCommandLint — JSON report building and validation (T009).
 *
 * Builds a `doccommandlint.report/v1` report (PROJECT_BOOK.md §6.3,
 * IMPLEMENTATION_PLAN.md §4.3) from a finished scan, validates it
 * against the frozen zod contract (T002 `scanReportSchema`, the runtime
 * counterpart of `schemas/report.schema.json`), and serializes it.
 *
 * Path rule (plan §4.3): a report must never contain an absolute path
 * outside the scanned directory. Every path that enters the report is
 * relativized against the scan root; an absolute path that escapes the
 * root is reduced to its file name so no private directory layout
 * leaks into the machine-readable report.
 */

import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import {
  parseReport,
  type ParseResult,
} from "../config/load.js";
import type {
  Diagnostic,
  RegistrySource,
  ReportMetrics,
  ScanReport,
} from "../core/types.js";
import { REPORT_CONTRACT_ID } from "../core/types.js";
import { TOOL_VERSION } from "./types.js";

/* ------------------------------------------------------------------ */
/* Path relativization                                                 */
/* ------------------------------------------------------------------ */

/**
 * Relativize one path against the scan root.
 *
 * - A relative path is returned unchanged (normalised to `/`).
 * - An absolute path inside the root becomes root-relative.
 * - An absolute path outside the root becomes just its file name —
 *   the report must not carry private absolute paths.
 */
export function relativizePath(filePath: string, scanRoot: string): string {
  const normalized = filePath.split("\\").join("/");
  if (!isAbsolute(filePath)) return normalized;
  const root = resolve(scanRoot);
  const rel = relative(root, resolve(filePath)).split(sep).join("/");
  if (rel === ".." || rel.startsWith("../") || rel === "") {
    return basename(filePath);
  }
  return rel;
}

/**
 * Relativize a free-form `registrySource` label (e.g.
 * `help-snapshot:fixtures/gemini-help.txt` or
 * `manifest:/abs/path/doccommandlint.registry.json`): any absolute
 * path embedded in it is relativized the same way as a file path.
 */
export function relativizeRegistrySourceLabel(
  label: string,
  scanRoot: string,
): string {
  // Only a path that starts at a token boundary (start of string, or
  // after whitespace / `:` / `,` / `;` / `=`) can be an absolute path:
  // the `/` inside a relative path such as `fixtures/gemini-help.txt`
  // must not be treated as the start of one.
  const posix = label.replace(
    /(^|[ \t:;,=])((?:\/[^\s:;,]+)+)/g,
    (whole, prefix: string, candidate: string) =>
      isAbsolute(candidate)
        ? `${prefix}${relativizePath(candidate, scanRoot)}`
        : whole,
  );
  return posix.replace(
    /(^|[ \t:;,=])([A-Za-z]:\\[^\s:;,]+)/g,
    (whole, prefix: string, candidate: string) =>
      isAbsolute(candidate)
        ? `${prefix}${relativizePath(candidate, scanRoot)}`
        : whole,
  );
}

/* ------------------------------------------------------------------ */
/* Report building                                                     */
/* ------------------------------------------------------------------ */

/** Inputs for {@link buildScanReport}. */
export interface BuildScanReportInput {
  /** Canonical (key-sorted) SHA-256 of the config (T002). */
  configHash: string;
  /** Ids of the targets that were scanned. */
  targets: string[];
  /** Registry sources, already relativized where applicable. */
  registrySources: RegistrySource[];
  filesScanned: number;
  referencesExtracted: number;
  diagnostics: Diagnostic[];
  /** Root directory paths in the report are relative to. */
  scanRoot: string;
  /** Timestamp override (tests); defaults to the current UTC time. */
  scanTimestamp?: string;
}

/** Count error/warning/info diagnostics and unverifiable ones. */
export function computeMetrics(diagnostics: readonly Diagnostic[]): ReportMetrics {
  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  let unverifiableCount = 0;
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === "error") errorCount += 1;
    else if (diagnostic.severity === "warning") warningCount += 1;
    else infoCount += 1;
    if (diagnostic.confidence === "unverifiable") unverifiableCount += 1;
  }
  return { errorCount, warningCount, infoCount, unverifiableCount };
}

/**
 * Build a complete `doccommandlint.report/v1` report. Diagnostic file
 * paths and registry source paths are relativized against `scanRoot`;
 * metrics are derived from the diagnostics (production scans never
 * set precision/recall — those are only for golden-labelled data).
 */
export function buildScanReport(input: BuildScanReportInput): ScanReport {
  const diagnostics: Diagnostic[] = input.diagnostics.map((d) => {
    const copy: Diagnostic = {
      ...d,
      file: relativizePath(d.file, input.scanRoot),
    };
    if (d.registrySource !== undefined) {
      copy.registrySource = relativizeRegistrySourceLabel(
        d.registrySource,
        input.scanRoot,
      );
    }
    return copy;
  });
  const registrySources: RegistrySource[] = input.registrySources.map(
    (source) => {
      const copy: RegistrySource = { ...source };
      if (source.path !== undefined) {
        copy.path = relativizePath(source.path, input.scanRoot);
      }
      return copy;
    },
  );
  return {
    schemaVersion: REPORT_CONTRACT_ID,
    toolVersion: TOOL_VERSION,
    scanTimestamp: input.scanTimestamp ?? new Date().toISOString(),
    configHash: input.configHash,
    targets: [...input.targets],
    registrySources,
    filesScanned: input.filesScanned,
    referencesExtracted: input.referencesExtracted,
    diagnostics,
    metrics: computeMetrics(diagnostics),
  };
}

/* ------------------------------------------------------------------ */
/* Validation and serialization                                        */
/* ------------------------------------------------------------------ */

/**
 * Validate a report against the frozen `doccommandlint.report/v1`
 * contract (T002 zod schema, kept in sync with
 * `schemas/report.schema.json` by `tests/config/schemas-sync.test.ts`).
 * Returns the zod parse result: `{ ok: true, value }` or
 * `{ ok: false, errors }`.
 */
export function validateReport(report: unknown): ParseResult<ScanReport> {
  return parseReport(report);
}

/** Serialize a report as indented JSON (trailing newline included). */
export function serializeReport(report: ScanReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}
