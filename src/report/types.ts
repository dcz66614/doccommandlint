/**
 * P043 DocCommandLint — report shared types (T009).
 *
 * Exit codes (PROJECT_BOOK.md §4.2, frozen):
 *
 * - 0 — scan succeeded, no deterministic errors;
 * - 1 — deterministic document command errors were found;
 * - 2 — configuration, input or schema invalid;
 * - 3 — registry read failure, or required target information
 *   unavailable.
 *
 * `UNVERIFIABLE` diagnostics never cause exit code 1 on their own.
 */

import type { ScanReport } from "../core/types.js";
import type { HtmlReportOptions } from "./html.js";

/** Tool version, kept in sync with `package.json`. */
export const TOOL_VERSION = "0.1.0";

/** Scan succeeded, no deterministic errors. */
export const EXIT_OK = 0 as const;
/** Deterministic document command errors were found. */
export const EXIT_FINDINGS = 1 as const;
/** Configuration, input or schema invalid. */
export const EXIT_INVALID_INPUT = 2 as const;
/** Registry read failure, or required target information unavailable. */
export const EXIT_REGISTRY_UNAVAILABLE = 3 as const;

/** All exit codes the CLI may return. */
export type ExitCode =
  | typeof EXIT_OK
  | typeof EXIT_FINDINGS
  | typeof EXIT_INVALID_INPUT
  | typeof EXIT_REGISTRY_UNAVAILABLE;

/** Report formats `scan --format` accepts (comma-separated). */
export type ReportFormat = "table" | "json" | "html";

/** The report formats, in the order they are written. */
export const REPORT_FORMATS: readonly ReportFormat[] = [
  "table",
  "json",
  "html",
];

/**
 * Exit code for a finished scan report: 1 when the report carries at
 * least one `error` diagnostic, 0 otherwise. `UNVERIFIABLE`
 * diagnostics (info, `confidence: "unverifiable"`) never cause 1.
 */
export function exitCodeForReport(report: ScanReport): ExitCode {
  return report.metrics.errorCount > 0 ? EXIT_FINDINGS : EXIT_OK;
}

/**
 * HTML report renderer interface (T010 contract).
 *
 * T010 owns `src/report/html.ts` and implements this interface: given a
 * `ScanReport`, it returns a single self-contained offline HTML string
 * (no remote fonts, scripts, icons or CDN; document content escaped).
 * T009 only calls it through a dynamic import so the scan pipeline
 * does not hard-depend on the parallel T010 module; when the module is
 * not present yet, the CLI falls back to a clearly-marked placeholder
 * renderer (see `src/cli/scan.ts`).
 *
 * The optional second parameter carries the extras the report itself
 * does not contain (T010 `HtmlReportOptions`): source lines for the
 * snippet pane and full registry entries for the evidence pane.
 * T012 wires them through from the scan pipeline; callers that pass
 * no options get the report-only rendering, unchanged.
 */
export interface HtmlReportRenderer {
  renderHtmlReport(report: ScanReport, options?: HtmlReportOptions): string;
}
