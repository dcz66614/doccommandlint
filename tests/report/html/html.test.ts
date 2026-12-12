/**
 * P043 T010 — unit tests for the offline HTML report.
 *
 * Covers: summary counts, HTML escaping (XSS fixtures), the pure
 * filter logic, snippet highlighting, registry-evidence lookup, and
 * the single-file/offline guarantees (no external resource references).
 */
import { describe, expect, it } from "vitest";
import type { Diagnostic, RegistryEntry, ScanReport } from "../../../src/core/types.js";
import {
  diagnosticMatchesFilters,
  escapeHtml,
  filterDiagnostics,
  findRegistryEntry,
  highlightSnippet,
  renderHtmlReport,
} from "../../../src/report/html.js";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

export function sampleDiagnostic(overrides: Partial<Diagnostic> = {}): Diagnostic {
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
    registrySource: "source-ast:packages/cli/src/ui/commands",
    confidence: "confirmed",
    message: "Slash command is not present in the current registry.",
    ...overrides,
  };
}

export function sampleReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    schemaVersion: "doccommandlint.report/v1",
    toolVersion: "0.1.0",
    scanTimestamp: "2026-12-09T13:00:00.000Z",
    configHash: "a".repeat(64),
    targets: ["gemini", "opencode"],
    registrySources: [
      { kind: "source-ast", path: "packages/cli/src/ui/commands" },
      { kind: "help-snapshot", path: "fixtures/opencode-help.txt" },
    ],
    filesScanned: 2,
    referencesExtracted: 4,
    diagnostics: [
      sampleDiagnostic(),
      sampleDiagnostic({
        ruleId: "DCL-OPTION-UNKNOWN",
        severity: "error",
        file: "docs/tutorial.md",
        line: 7,
        column: 1,
        reference: "gemini config list --bogus",
        targetId: "gemini",
        message: "Option --bogus is not defined for command config list.",
      }),
      sampleDiagnostic({
        ruleId: "DCL-ANCHOR-MISSING",
        severity: "warning",
        file: "README.md",
        line: 12,
        column: 3,
        reference: "#missing-heading",
        targetId: undefined,
        registryVersion: undefined,
        registrySource: undefined,
        registryCompleteness: "complete",
        confidence: "confirmed",
        message: "Local fragment has no matching heading.",
      }),
      sampleDiagnostic({
        ruleId: "DCL-REGISTRY-INCOMPLETE",
        severity: "info",
        file: "README.md",
        line: 20,
        column: 1,
        reference: "/maybe-cmd",
        targetId: "opencode",
        registryVersion: undefined,
        registryCompleteness: "partial",
        registrySource: "opencode-config:.opencode/commands",
        confidence: "unverifiable",
        message: "Registry is partial, so absence cannot be confirmed.",
      }),
    ],
    metrics: {
      errorCount: 2,
      warningCount: 1,
      infoCount: 1,
      unverifiableCount: 1,
    },
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* Summary and layout                                                  */
/* ------------------------------------------------------------------ */

describe("renderHtmlReport summary", () => {
  it("shows the scan counts from the report metrics", () => {
    const html = renderHtmlReport(sampleReport());
    expect(html).toContain('id="summary-files">2<');
    expect(html).toContain('id="summary-references">4<');
    expect(html).toContain('id="summary-errors" class="sev-error">2<');
    expect(html).toContain('id="summary-warnings" class="sev-warning">1<');
    expect(html).toContain('id="summary-unverifiable" class="sev-info">1<');
  });

  it("shows the footer provenance fields", () => {
    const html = renderHtmlReport(sampleReport());
    expect(html).toContain("doccommandlint.report/v1");
    expect(html).toContain("2026-12-09T13:00:00.000Z");
    expect(html).toContain("0.1.0");
    expect(html).toContain("a".repeat(64));
  });

  it("groups diagnostics by file and shows line numbers", () => {
    const html = renderHtmlReport(sampleReport());
    expect(html).toContain("docs/tutorial.md");
    expect(html).toContain("README.md");
    expect(html).toContain("docs/tutorial.md:3:5");
    expect(html).toContain("docs/tutorial.md:7:1");
    expect(html).toContain("README.md:12:3");
  });

  it("renders an empty report without diagnostics", () => {
    const html = renderHtmlReport(sampleReport({ diagnostics: [], metrics: {
      errorCount: 0, warningCount: 0, infoCount: 0, unverifiableCount: 0,
    } }));
    expect(html).toContain("No diagnostics");
    expect(html).toContain('id="summary-errors" class="sev-error">0<');
  });

  it("offers filter options for every rule and target present", () => {
    const html = renderHtmlReport(sampleReport());
    for (const rule of ["DCL-SLASH-UNKNOWN", "DCL-OPTION-UNKNOWN", "DCL-ANCHOR-MISSING", "DCL-REGISTRY-INCOMPLETE"]) {
      expect(html).toContain(`<option value="${rule}">${rule}</option>`);
    }
    expect(html).toContain('<option value="gemini">gemini</option>');
    expect(html).toContain('<option value="opencode">opencode</option>');
  });
});

/* ------------------------------------------------------------------ */
/* Escaping (PROJECT_BOOK.md §10.1 item 5)                             */
/* ------------------------------------------------------------------ */

describe("escapeHtml", () => {
  it("escapes all five HTML-special characters", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  it("does not double-escape already-escaped input", () => {
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });
});

describe("renderHtmlReport escaping", () => {
  const evil = sampleReport({
    diagnostics: [
      sampleDiagnostic({
        file: `x"><img src=x onerror=alert(1)>.md`,
        reference: `<script>alert("pwned")</script>`,
        message: `a & b < c > d "quoted" 'single'`,
        registrySource: `</style><script>alert(2)</script>`,
      }),
    ],
    metrics: { errorCount: 1, warningCount: 0, infoCount: 0, unverifiableCount: 0 },
  });

  it("never emits the attacker's markup as live HTML", () => {
    const html = renderHtmlReport(evil);
    expect(html).not.toContain("<script>alert(");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("</style><script>");
    // The payloads survive only as escaped text.
    expect(html).toContain("&lt;script&gt;alert(&quot;pwned&quot;)&lt;/script&gt;");
    expect(html).toContain("x&quot;&gt;&lt;img src=x onerror=alert(1)&gt;.md");
    expect(html).toContain("a &amp; b &lt; c &gt; d &quot;quoted&quot; &#39;single&#39;");
  });

  it("escapes attribute values so quotes cannot break out", () => {
    const html = renderHtmlReport(evil);
    expect(html).toContain('data-reference="&lt;script&gt;alert(&quot;pwned&quot;)&lt;/script&gt;"');
    expect(html).not.toContain('data-reference="<script>');
  });

  it("escapes a malicious snippet line before highlighting it", () => {
    const html = renderHtmlReport(sampleReport(), {
      snippets: new Map([
        ["docs/tutorial.md:3", `Run /shells <img src=x onerror=alert(3)> now`],
      ]),
    });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(3)&gt;");
    expect(html).toContain("Run <mark>/shells</mark>");
  });
});

/* ------------------------------------------------------------------ */
/* Offline single-file guarantee                                       */
/* ------------------------------------------------------------------ */

describe("offline single-file guarantee", () => {
  it("references no external resources", () => {
    const html = renderHtmlReport(sampleReport());
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/url\(/i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/src\s*=/i);
    expect(html).not.toMatch(/href\s*=/i);
  });

  it("is a complete document with inline CSS and script only", () => {
    const html = renderHtmlReport(sampleReport());
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<style>");
    expect(html).toContain("<script>");
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Filter logic                                                        */
/* ------------------------------------------------------------------ */

describe("filterDiagnostics", () => {
  const diagnostics = sampleReport().diagnostics;

  it("returns everything with no filters set", () => {
    expect(filterDiagnostics(diagnostics, {})).toHaveLength(4);
    expect(filterDiagnostics(diagnostics, { severity: "all", ruleId: "all", targetId: "all" })).toHaveLength(4);
  });

  it("filters by severity", () => {
    expect(filterDiagnostics(diagnostics, { severity: "error" })).toHaveLength(2);
    expect(filterDiagnostics(diagnostics, { severity: "warning" })).toHaveLength(1);
    expect(filterDiagnostics(diagnostics, { severity: "info" })).toHaveLength(1);
  });

  it("filters by rule id", () => {
    const out = filterDiagnostics(diagnostics, { ruleId: "DCL-ANCHOR-MISSING" });
    expect(out).toHaveLength(1);
    expect(out[0]?.file).toBe("README.md");
  });

  it("filters by target CLI", () => {
    expect(filterDiagnostics(diagnostics, { targetId: "gemini" })).toHaveLength(2);
    expect(filterDiagnostics(diagnostics, { targetId: "opencode" })).toHaveLength(1);
    // A diagnostic with no targetId must not match a named target.
    expect(filterDiagnostics(diagnostics, { targetId: "gemini" }).some((d) => d.ruleId === "DCL-ANCHOR-MISSING")).toBe(false);
  });

  it("combines filters with AND", () => {
    expect(filterDiagnostics(diagnostics, { severity: "error", targetId: "gemini" })).toHaveLength(2);
    expect(filterDiagnostics(diagnostics, { severity: "warning", targetId: "gemini" })).toHaveLength(0);
  });

  it("diagnosticMatchesFilters agrees with the list filter", () => {
    for (const d of diagnostics) {
      expect(diagnosticMatchesFilters(d, { severity: "error" })).toBe(d.severity === "error");
    }
  });
});

/* ------------------------------------------------------------------ */
/* Snippet highlighting                                                */
/* ------------------------------------------------------------------ */

describe("highlightSnippet", () => {
  it("highlights the reference span at the 1-based column", () => {
    expect(highlightSnippet("Run /shells now", 5, 7)).toBe(
      "Run <mark>/shells</mark> now",
    );
  });

  it("clamps out-of-range columns and lengths", () => {
    expect(highlightSnippet("abc", 99, 5)).toBe("abc<mark></mark>");
    expect(highlightSnippet("abc", 2, 99)).toBe("a<mark>bc</mark>");
    expect(highlightSnippet("abc", 0, 2)).toBe("<mark>ab</mark>c");
  });

  it("escapes the line before marking", () => {
    expect(highlightSnippet("a <b> c", 1, 7)).toBe("<mark>a &lt;b&gt; c</mark>");
  });
});

/* ------------------------------------------------------------------ */
/* Registry evidence                                                   */
/* ------------------------------------------------------------------ */

describe("findRegistryEntry", () => {
  const entries: RegistryEntry[] = [
    {
      targetId: "gemini",
      version: "1.2.3",
      kind: "cli-command",
      path: ["config", "list"],
      aliases: ["cfg"],
      options: [
        { long: "help", short: "h", scopePath: ["config", "list"] },
        { long: "json", takesValue: false, scopePath: ["config", "list"] },
      ],
      sourceKind: "help-snapshot",
      completeness: "complete",
      sourcePath: "fixtures/gemini-help.txt",
    },
    {
      targetId: "gemini",
      kind: "slash-command",
      path: ["shells"],
      aliases: ["bashes"],
      options: [],
      sourceKind: "source-ast",
      completeness: "complete",
    },
  ];

  it("finds a CLI entry from the reference text", () => {
    const d = sampleDiagnostic({ reference: "gemini config list --bogus" });
    const entry = findRegistryEntry(d, entries);
    expect(entry?.path).toEqual(["config", "list"]);
  });

  it("finds a slash entry from the reference text", () => {
    const d = sampleDiagnostic({ reference: "/shells" });
    const entry = findRegistryEntry(d, entries);
    expect(entry?.path).toEqual(["shells"]);
  });

  it("returns undefined when no entry matches", () => {
    const d = sampleDiagnostic({ reference: "gemini frobnicate" });
    expect(findRegistryEntry(d, entries)).toBeUndefined();
  });
});

describe("renderHtmlReport registry evidence", () => {
  const entries: RegistryEntry[] = [
    {
      targetId: "gemini",
      version: "1.2.3",
      kind: "cli-command",
      path: ["config", "list"],
      aliases: ["cfg"],
      options: [{ long: "help", short: "h", scopePath: ["config", "list"] }],
      sourceKind: "help-snapshot",
      completeness: "complete",
      sourcePath: "fixtures/gemini-help.txt",
    },
  ];

  it("shows the matching entry's path, alias and options", () => {
    const report = sampleReport({
      diagnostics: [
        sampleDiagnostic({
          reference: "gemini config list --bogus",
          ruleId: "DCL-OPTION-UNKNOWN",
        }),
      ],
    });
    const html = renderHtmlReport(report, { registryEntries: entries });
    expect(html).toContain("config list");
    expect(html).toContain("cfg");
    expect(html).toContain("--help");
    expect(html).toContain("fixtures/gemini-help.txt");
  });

  it("shows registry metadata even with no entry match", () => {
    const html = renderHtmlReport(sampleReport());
    expect(html).toContain("Registry version");
    expect(html).toContain("1.2.3");
    expect(html).toContain("source-ast:packages/cli/src/ui/commands");
    expect(html).toContain("complete");
    expect(html).toContain("No registry entry matches this reference");
  });

  it("shows the source line snippet when snippets are supplied", () => {
    const html = renderHtmlReport(sampleReport(), {
      snippets: { "docs/tutorial.md:3": "Run /shells to open the list." },
    });
    expect(html).toContain("Run <mark>/shells</mark> to open the list.");
  });
});
