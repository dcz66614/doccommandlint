/**
 * P043 DocCommandLint — terminal (table) report (T009).
 *
 * Renders a `ScanReport` as plain text for the terminal
 * (PROJECT_BOOK.md §4.1/§4.2): a one-line summary with the error,
 * warning and unverifiable counts, then one block per diagnostic with
 * file, line/column, rule id, severity, the reference text and the
 * human-readable message. Plain text only — no ANSI colours — so the
 * output is stable for CI logs and for tests.
 */

import type { Diagnostic, ScanReport } from "../core/types.js";

/** One-line summary: `doccommandlint: 2 file(s), 3 reference(s) — 1 error(s), 0 warning(s), 1 unverifiable`. */
export function formatSummaryLine(report: ScanReport): string {
  const { errorCount, warningCount, unverifiableCount } = report.metrics;
  return (
    `doccommandlint: ${report.filesScanned} file(s), ` +
    `${report.referencesExtracted} reference(s) — ` +
    `${errorCount} error(s), ${warningCount} warning(s), ` +
    `${unverifiableCount} unverifiable`
  );
}

/** Format one diagnostic as a terminal block. */
export function formatDiagnostic(diagnostic: Diagnostic): string {
  const lines: string[] = [];
  lines.push(
    `${diagnostic.severity.toUpperCase()} ${diagnostic.ruleId} ` +
      `${diagnostic.file}:${diagnostic.line}:${diagnostic.column}`,
  );
  lines.push(`  reference: ${diagnostic.reference}`);
  if (diagnostic.targetId !== undefined) {
    lines.push(`  target: ${diagnostic.targetId}`);
  }
  if (diagnostic.registrySource !== undefined) {
    lines.push(
      `  registry: ${diagnostic.registrySource} (${diagnostic.registryCompleteness})`,
    );
  }
  lines.push(`  ${diagnostic.message}`);
  return lines.join("\n");
}

/**
 * Format the whole report for the terminal: summary line, then the
 * diagnostics grouped in report order (already file order from the
 * scan), then a final `No deterministic errors found.` line when
 * there is nothing to show — or a findings line otherwise.
 */
export function formatTerminalReport(report: ScanReport): string {
  const lines: string[] = [formatSummaryLine(report), ""];
  if (report.diagnostics.length === 0) {
    lines.push("No diagnostics.");
  } else {
    lines.push(
      report.diagnostics.map((d) => formatDiagnostic(d)).join("\n\n"),
    );
  }
  lines.push("");
  lines.push(
    report.metrics.errorCount > 0
      ? `Found ${report.metrics.errorCount} deterministic error(s).`
      : "No deterministic errors found.",
  );
  return `${lines.join("\n")}\n`;
}
