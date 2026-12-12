/**
 * P043 T009 — JSON report tests.
 *
 * Covers `src/report/json.ts` (PROJECT_BOOK.md §6.3/§7.2,
 * IMPLEMENTATION_PLAN.md §4.3/§5 T009): a built report carries every
 * frozen `doccommandlint.report/v1` field, passes the frozen zod
 * contract (the runtime counterpart of `schemas/report.schema.json`),
 * carries no absolute path outside the scan root, and serializes to
 * JSON that re-validates.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Diagnostic, ScanReport } from "../../../src/core/types.js";
import {
  buildScanReport,
  computeMetrics,
  relativizePath,
  relativizeRegistrySourceLabel,
  serializeReport,
  validateReport,
} from "../../../src/report/json.js";
import { exitCodeForReport } from "../../../src/report/types.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

function errorDiagnostic(): Diagnostic {
  return {
    ruleId: "DCL-SLASH-UNKNOWN",
    severity: "error",
    file: "docs/tutorial.md",
    line: 3,
    column: 5,
    reference: "/shells",
    targetId: "gemini",
    registryVersion: "1.2.3",
    registryCompleteness: "complete",
    registrySource: "help-snapshot:fixtures/gemini-help.txt",
    confidence: "confirmed",
    message: "Slash command is not present in the current registry.",
  };
}

function infoDiagnostic(): Diagnostic {
  return {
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
  };
}

function buildReport(diagnostics: Diagnostic[]): ScanReport {
  return buildScanReport({
    configHash: "b".repeat(64),
    targets: ["gemini", "opencode"],
    registrySources: [
      { kind: "help-snapshot", path: "fixtures/gemini-help.txt" },
    ],
    filesScanned: 2,
    referencesExtracted: 3,
    diagnostics,
    scanRoot: "/repo",
    scanTimestamp: "2026-12-09T13:30:00.000Z",
  });
}

describe("buildScanReport — frozen report fields", () => {
  it("carries every doccommandlint.report/v1 field", () => {
    const report = buildReport([errorDiagnostic(), infoDiagnostic()]);
    expect(report.schemaVersion).toBe("doccommandlint.report/v1");
    expect(report.toolVersion).toBe("0.1.0");
    expect(report.scanTimestamp).toBe("2026-12-09T13:30:00.000Z");
    expect(report.configHash).toBe("b".repeat(64));
    expect(report.targets).toEqual(["gemini", "opencode"]);
    expect(report.registrySources).toEqual([
      { kind: "help-snapshot", path: "fixtures/gemini-help.txt" },
    ]);
    expect(report.filesScanned).toBe(2);
    expect(report.referencesExtracted).toBe(3);
    expect(report.diagnostics).toHaveLength(2);
    expect(report.metrics).toEqual({
      errorCount: 1,
      warningCount: 0,
      infoCount: 1,
      unverifiableCount: 1,
    });
    // No precision/recall on a production scan (plan §4.3 / types.ts).
    expect(report.metrics.precision).toBeUndefined();
    expect(report.metrics.recall).toBeUndefined();
  });

  it("defaults scanTimestamp to a UTC ISO timestamp", () => {
    const report = buildScanReport({
      configHash: "c".repeat(64),
      targets: ["gemini"],
      registrySources: [],
      filesScanned: 0,
      referencesExtracted: 0,
      diagnostics: [],
      scanRoot: "/repo",
    });
    expect(report.scanTimestamp).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
  });
});

describe("computeMetrics", () => {
  it("counts severities and unverifiable diagnostics", () => {
    expect(
      computeMetrics([
        errorDiagnostic(),
        { ...errorDiagnostic(), severity: "warning", ruleId: "DCL-ANCHOR-MISSING" },
        infoDiagnostic(),
      ]),
    ).toEqual({
      errorCount: 1,
      warningCount: 1,
      infoCount: 1,
      unverifiableCount: 1,
    });
  });

  it("counts zero diagnostics as zero", () => {
    expect(computeMetrics([])).toEqual({
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      unverifiableCount: 0,
    });
  });
});

describe("validateReport — JSON schema validation", () => {
  it("accepts a built report", () => {
    expect(validateReport(buildReport([errorDiagnostic()])).ok).toBe(true);
  });

  it("accepts a report with no diagnostics", () => {
    expect(validateReport(buildReport([])).ok).toBe(true);
  });

  it("rejects a report missing a required field", () => {
    const report = buildReport([]) as unknown as Record<string, unknown>;
    delete report.configHash;
    expect(validateReport(report).ok).toBe(false);
  });

  it("rejects a report with an unknown top-level field", () => {
    const report = buildReport([]) as unknown as Record<string, unknown>;
    report.extraField = "nope";
    expect(validateReport(report).ok).toBe(false);
  });

  it("rejects a non-hex configHash", () => {
    const report = buildReport([]);
    report.configHash = "not-a-sha256";
    expect(validateReport(report).ok).toBe(false);
  });

  it("rejects a diagnostic with an illegal severity", () => {
    const report = buildReport([errorDiagnostic()]);
    (report.diagnostics[0] as unknown as Record<string, unknown>).severity =
      "fatal";
    expect(validateReport(report).ok).toBe(false);
  });

  it("matches the committed schemas/report.schema.json required fields", async () => {
    const schema = JSON.parse(
      await readFile(
        path.join(REPO_ROOT, "schemas", "report.schema.json"),
        "utf8",
      ),
    ) as { required: string[]; properties: Record<string, unknown> };
    const report = buildReport([errorDiagnostic()]);
    for (const field of schema.required as string[]) {
      expect(report).toHaveProperty(field);
    }
    // No report key may fall outside the schema's declared properties.
    for (const key of Object.keys(report)) {
      expect(schema.properties).toHaveProperty(key);
    }
    expect(schema.properties["schemaVersion"]).toMatchObject({
      const: "doccommandlint.report/v1",
    });
  });
});

describe("serializeReport", () => {
  it("round-trips through validation", () => {
    const report = buildReport([errorDiagnostic(), infoDiagnostic()]);
    const parsed = JSON.parse(serializeReport(report)) as unknown;
    expect(validateReport(parsed).ok).toBe(true);
  });

  it("ends with a newline", () => {
    expect(serializeReport(buildReport([])).endsWith("\n")).toBe(true);
  });
});

describe("relativizePath — no private absolute paths in reports", () => {
  it("keeps relative paths unchanged", () => {
    expect(relativizePath("docs/guide.md", "/repo")).toBe("docs/guide.md");
  });

  it("makes an absolute path inside the scan root relative", () => {
    expect(relativizePath("/repo/docs/guide.md", "/repo")).toBe(
      "docs/guide.md",
    );
  });

  it("reduces an absolute path outside the scan root to its file name", () => {
    expect(relativizePath("/home/sam/secret/notes.md", "/repo")).toBe(
      "notes.md",
    );
    expect(relativizePath("/etc/passwd", "/repo")).toBe("passwd");
  });

  it("relativizes diagnostic file paths when building a report", () => {
    const diagnostic = errorDiagnostic();
    diagnostic.file = "/repo/docs/tutorial.md";
    const report = buildReport([diagnostic]);
    expect(report.diagnostics[0]?.file).toBe("docs/tutorial.md");
  });

  it("reduces an outside-root diagnostic file path to its file name", () => {
    const diagnostic = errorDiagnostic();
    diagnostic.file = "/home/sam/secret/tutorial.md";
    const report = buildReport([diagnostic]);
    expect(report.diagnostics[0]?.file).toBe("tutorial.md");
  });

  it("relativizes absolute paths embedded in registry source labels", () => {
    expect(
      relativizeRegistrySourceLabel(
        "manifest:/repo/registry.json",
        "/repo",
      ),
    ).toBe("manifest:registry.json");
    expect(
      relativizeRegistrySourceLabel(
        "manifest:/home/sam/secret/registry.json",
        "/repo",
      ),
    ).toBe("manifest:registry.json");
    expect(
      relativizeRegistrySourceLabel(
        "help-snapshot:fixtures/gemini-help.txt",
        "/repo",
      ),
    ).toBe("help-snapshot:fixtures/gemini-help.txt");
  });
});

describe("exitCodeForReport", () => {
  it("is 1 when an error diagnostic is present", () => {
    expect(exitCodeForReport(buildReport([errorDiagnostic()]))).toBe(1);
  });

  it("is 0 when only warnings/info (including UNVERIFIABLE) are present", () => {
    expect(exitCodeForReport(buildReport([infoDiagnostic()]))).toBe(0);
    expect(exitCodeForReport(buildReport([]))).toBe(0);
  });
});
