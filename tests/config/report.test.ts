/**
 * P043 T002 — report contract tests.
 *
 * Covers the `doccommandlint.report/v1` contract (PROJECT_BOOK.md §6.3/§7.2,
 * IMPLEMENTATION_PLAN.md §4.3): a legal report passes, and illegal
 * severities, confidences, rule ids and counters are rejected.
 */

import { describe, expect, it } from "vitest";
import { parseReport, type ScanReport } from "../../src/config/index.js";

function validReport(): ScanReport {
  return {
    schemaVersion: "doccommandlint.report/v1",
    toolVersion: "0.1.0",
    scanTimestamp: "2026-12-09T13:30:00.000Z",
    configHash: "a".repeat(64),
    targets: ["gemini"],
    registrySources: [
      { kind: "help-snapshot", path: "fixtures/gemini-help.txt" },
    ],
    filesScanned: 2,
    referencesExtracted: 3,
    diagnostics: [
      {
        ruleId: "DCL-SLASH-UNKNOWN",
        severity: "error",
        file: "docs/tutorial.md",
        line: 3,
        column: 5,
        reference: "/shells",
        targetId: "gemini",
        registryVersion: "1.2.3",
        registryCompleteness: "complete",
        registrySource: "help-snapshot",
        confidence: "confirmed",
        message: "Slash command is not present in the current registry.",
      },
      {
        ruleId: "DCL-REGISTRY-INCOMPLETE",
        severity: "info",
        file: "docs/other.md",
        line: 10,
        column: 1,
        reference: "opencode /custom",
        targetId: "opencode",
        registryCompleteness: "partial",
        confidence: "unverifiable",
        message: "Registry is partial; the reference cannot be confirmed.",
      },
    ],
    metrics: {
      errorCount: 1,
      warningCount: 0,
      infoCount: 1,
      unverifiableCount: 1,
    },
  };
}

describe("parseReport — legal reports", () => {
  it("accepts a minimal legal report", () => {
    expect(parseReport(validReport()).ok).toBe(true);
  });

  it("accepts a report with no diagnostics", () => {
    const report = validReport();
    report.diagnostics = [];
    report.metrics = {
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      unverifiableCount: 0,
    };
    expect(parseReport(report).ok).toBe(true);
  });

  it("accepts precision/recall when golden labels exist", () => {
    const report = validReport();
    report.metrics.precision = 0.97;
    report.metrics.recall = 0.95;
    expect(parseReport(report).ok).toBe(true);
  });
});

describe("parseReport — illegal diagnostics", () => {
  it("rejects an unknown severity", () => {
    const report = validReport();
    (report.diagnostics[0] as unknown as Record<string, unknown>).severity = "fatal";
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects an unknown confidence", () => {
    const report = validReport();
    (report.diagnostics[0] as unknown as Record<string, unknown>).confidence = "likely";
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects an unknown ruleId", () => {
    const report = validReport();
    (report.diagnostics[0] as unknown as Record<string, unknown>).ruleId = "DCL-NOPE";
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects an illegal registryCompleteness on a diagnostic", () => {
    const report = validReport();
    (report.diagnostics[0] as unknown as Record<string, unknown>).registryCompleteness =
      "full";
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects a line number of 0 (positions are 1-based)", () => {
    const report = validReport();
    report.diagnostics[0].line = 0;
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects a diagnostic without a message", () => {
    const report = validReport();
    delete (report.diagnostics[0] as unknown as Record<string, unknown>).message;
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects a diagnostic with an unknown field (frozen schema)", () => {
    const report = validReport();
    (report.diagnostics[0] as unknown as Record<string, unknown>).suggestion =
      "use /other";
    expect(parseReport(report).ok).toBe(false);
  });
});

describe("parseReport — illegal report fields", () => {
  it("rejects a report schemaVersion other than doccommandlint.report/v1", () => {
    const report = validReport();
    (report as unknown as Record<string, unknown>).schemaVersion =
      "doccommandlint.report/v2";
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects a numeric schemaVersion (config/registry use 1, report uses the string id)", () => {
    const report = validReport();
    (report as unknown as Record<string, unknown>).schemaVersion = 1;
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects a negative filesScanned", () => {
    const report = validReport();
    report.filesScanned = -1;
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects a non-integer referencesExtracted", () => {
    const report = validReport();
    report.referencesExtracted = 1.5;
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects a configHash that is not a lowercase hex SHA-256", () => {
    for (const bad of ["abc", "A".repeat(64), "g".repeat(64), "a".repeat(63)]) {
      const report = validReport();
      report.configHash = bad;
      expect(parseReport(report).ok).toBe(false);
    }
  });

  it("rejects a non-ISO scanTimestamp", () => {
    const report = validReport();
    report.scanTimestamp = "Dec 9 2026";
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects an empty targets array", () => {
    const report = validReport();
    report.targets = [];
    expect(parseReport(report).ok).toBe(false);
  });

  it("rejects precision above 1 and recall below 0", () => {
    const over = validReport();
    over.metrics.precision = 1.5;
    expect(parseReport(over).ok).toBe(false);
    const under = validReport();
    under.metrics.recall = -0.1;
    expect(parseReport(under).ok).toBe(false);
  });
});
