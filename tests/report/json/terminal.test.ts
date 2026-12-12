/**
 * P043 T009 — terminal report tests.
 *
 * Covers `src/report/terminal.ts` (PROJECT_BOOK.md §4.1/§4.2): the
 * table format shows the error/warning/unverifiable counts and every
 * diagnostic with file, line/column, rule id, reference text and
 * message.
 */

import { describe, expect, it } from "vitest";
import type { Diagnostic, ScanReport } from "../../../src/core/types.js";
import {
  formatDiagnostic,
  formatSummaryLine,
  formatTerminalReport,
} from "../../../src/report/terminal.js";

function report(diagnostics: Diagnostic[]): ScanReport {
  return {
    schemaVersion: "doccommandlint.report/v1",
    toolVersion: "0.1.0",
    scanTimestamp: "2026-12-09T13:30:00.000Z",
    configHash: "a".repeat(64),
    targets: ["gemini"],
    registrySources: [],
    filesScanned: 2,
    referencesExtracted: 3,
    diagnostics,
    metrics: {
      errorCount: diagnostics.filter((d) => d.severity === "error").length,
      warningCount: diagnostics.filter((d) => d.severity === "warning")
        .length,
      infoCount: diagnostics.filter((d) => d.severity === "info").length,
      unverifiableCount: diagnostics.filter(
        (d) => d.confidence === "unverifiable",
      ).length,
    },
  };
}

function errorDiagnostic(): Diagnostic {
  return {
    ruleId: "DCL-SLASH-UNKNOWN",
    severity: "error",
    file: "docs/tutorial.md",
    line: 3,
    column: 5,
    reference: "/shells",
    targetId: "gemini",
    registryCompleteness: "complete",
    registrySource: "help-snapshot:fixtures/gemini-help.txt",
    confidence: "confirmed",
    message: "Slash command is not present in the current registry.",
  };
}

describe("formatSummaryLine", () => {
  it("shows files, references, errors, warnings and unverifiable counts", () => {
    expect(
      formatSummaryLine(
        report([
          errorDiagnostic(),
          {
            ruleId: "DCL-REGISTRY-INCOMPLETE",
            severity: "info",
            file: "docs/other.md",
            line: 1,
            column: 1,
            reference: "/custom",
            registryCompleteness: "partial",
            confidence: "unverifiable",
            message: "Registry is partial.",
          },
        ]),
      ),
    ).toBe(
      "doccommandlint: 2 file(s), 3 reference(s) — 1 error(s), 0 warning(s), 1 unverifiable",
    );
  });
});

describe("formatDiagnostic", () => {
  it("shows severity, rule, file:line:column, reference and message", () => {
    const text = formatDiagnostic(errorDiagnostic());
    expect(text).toContain("ERROR DCL-SLASH-UNKNOWN docs/tutorial.md:3:5");
    expect(text).toContain("reference: /shells");
    expect(text).toContain("target: gemini");
    expect(text).toContain(
      "registry: help-snapshot:fixtures/gemini-help.txt (complete)",
    );
    expect(text).toContain(
      "Slash command is not present in the current registry.",
    );
  });

  it("omits target/registry lines when they are absent", () => {
    const diagnostic: Diagnostic = {
      ruleId: "DCL-ANCHOR-MISSING",
      severity: "warning",
      file: "docs/guide.md",
      line: 7,
      column: 2,
      reference: "#missing",
      registryCompleteness: "complete",
      confidence: "confirmed",
      message: "Fragment #missing has no matching heading in this file.",
    };
    const text = formatDiagnostic(diagnostic);
    expect(text).toContain("WARNING DCL-ANCHOR-MISSING docs/guide.md:7:2");
    expect(text).not.toContain("target:");
    expect(text).not.toContain("registry:");
  });
});

describe("formatTerminalReport", () => {
  it("lists every diagnostic after the summary", () => {
    const text = formatTerminalReport(report([errorDiagnostic()]));
    expect(text).toContain("doccommandlint: 2 file(s), 3 reference(s)");
    expect(text).toContain("ERROR DCL-SLASH-UNKNOWN docs/tutorial.md:3:5");
    expect(text).toContain("Found 1 deterministic error(s).");
  });

  it("reports no deterministic errors when the report is clean", () => {
    const text = formatTerminalReport(report([]));
    expect(text).toContain("No diagnostics.");
    expect(text).toContain("No deterministic errors found.");
  });
});
