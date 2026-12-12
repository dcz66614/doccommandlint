/**
 * P043 DocCommandLint — offline single-file HTML report (T010).
 *
 * Renders a `ScanReport` (`doccommandlint.report/v1`, frozen in
 * `src/core/types.ts`) as one self-contained HTML document
 * (PROJECT_BOOK.md §4.3, IMPLEMENTATION_PLAN.md §5 T010):
 *
 * - header summary: documents scanned, references extracted, errors,
 *   warnings, unverifiable items;
 * - left: diagnostics grouped by file, filterable by severity, rule id
 *   and target CLI;
 * - middle: the document snippet for the selected diagnostic (file,
 *   line, column, inline highlight of the reference);
 * - right: registry evidence for the selected diagnostic (command
 *   path, options, aliases, version, source, completeness);
 * - footer: report schema version, scan time, tool version, config hash.
 *
 * The output is a single offline file: inline CSS and inline script
 * only, no remote fonts, scripts, icons or CDN links, and no external
 * resource references of any kind.
 *
 * Security invariant (PROJECT_BOOK.md §10.1 item 5): document content
 * is untrusted data. Every value interpolated into the HTML — text
 * nodes, attribute values and the inline script's data — goes through
 * `escapeHtml`. The page never injects raw document HTML, and the
 * inline script reads its data back out of the escaped DOM
 * (`dataset` / `textContent`), so a malicious reference such as
 * `<script>alert(1)</script>` or `"><img src=x onerror=...>` can only
 * ever appear as inert text.
 *
 * Two optional inputs extend the report without changing its contract:
 *
 * - `options.snippets`: a map from `"file:line"` to the source line
 *   text. `ScanReport` itself carries no source lines, so without this
 *   the middle pane shows the (escaped) reference text as the snippet.
 *   T012 may wire real source lines through this option.
 * - `options.registryEntries`: registry entries to look up for the
 *   right-hand evidence pane. Without them the pane shows the
 *   registry metadata carried by the diagnostic itself (version,
 *   source, completeness, confidence).
 */

import type {
  Diagnostic,
  DiagnosticRuleId,
  DiagnosticSeverity,
  RegistryEntry,
  ScanReport,
} from "../core/types.js";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

/** One filter dimension for the diagnostic list. */
export interface HtmlReportFilters {
  severity?: DiagnosticSeverity | "all";
  ruleId?: DiagnosticRuleId | "all";
  targetId?: string | "all";
}

/**
 * Optional extras for {@link renderHtmlReport}. Both are optional and
 * default to "not supplied": the report is fully usable from the
 * `ScanReport` alone.
 */
export interface HtmlReportOptions {
  /**
   * Source lines, keyed by `"${file}:${line}"` (line is 1-based).
   * The highlighted snippet shows the line with the reference span
   * marked; without an entry the reference text itself is shown.
   */
  snippets?: ReadonlyMap<string, string> | Record<string, string>;
  /**
   * Registry entries for the right-hand evidence pane. When an entry
   * matches the selected diagnostic's command, its path, options and
   * aliases are shown; otherwise the pane explains that no entry
   * matched (which, for an UNKNOWN diagnostic, is the finding).
   */
  registryEntries?: readonly RegistryEntry[];
}

/* ------------------------------------------------------------------ */
/* Escaping                                                            */
/* ------------------------------------------------------------------ */

/**
 * Escape a value for safe interpolation into HTML text or an
 * attribute value. Escapes `&` first so already-escaped input cannot
 * double-decode, then `<`, `>`, `"` and `'`.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* ------------------------------------------------------------------ */
/* Filtering (pure logic; the in-page script mirrors it)               */
/* ------------------------------------------------------------------ */

/** True when `diagnostic` passes every filter that is set. */
export function diagnosticMatchesFilters(
  diagnostic: Diagnostic,
  filters: HtmlReportFilters,
): boolean {
  if (
    filters.severity !== undefined &&
    filters.severity !== "all" &&
    diagnostic.severity !== filters.severity
  ) {
    return false;
  }
  if (
    filters.ruleId !== undefined &&
    filters.ruleId !== "all" &&
    diagnostic.ruleId !== filters.ruleId
  ) {
    return false;
  }
  if (
    filters.targetId !== undefined &&
    filters.targetId !== "all" &&
    (diagnostic.targetId ?? "") !== filters.targetId
  ) {
    return false;
  }
  return true;
}

/** The diagnostics that pass `filters`, in input order. */
export function filterDiagnostics(
  diagnostics: readonly Diagnostic[],
  filters: HtmlReportFilters,
): Diagnostic[] {
  return diagnostics.filter((d) => diagnosticMatchesFilters(d, filters));
}

/* ------------------------------------------------------------------ */
/* Snippet highlighting                                                */
/* ------------------------------------------------------------------ */

/**
 * Render one source line as escaped HTML with the reference span
 * highlighted. `column` is 1-based; `length` is the reference length
 * in characters. Out-of-range columns/lengths are clamped, so a
 * stale position can never break the markup.
 */
export function highlightSnippet(
  lineText: string,
  column: number,
  length: number,
): string {
  const chars = [...lineText];
  const start = Math.min(Math.max(column - 1, 0), chars.length);
  const end = Math.min(start + Math.max(length, 0), chars.length);
  const before = escapeHtml(chars.slice(0, start).join(""));
  const marked = escapeHtml(chars.slice(start, end).join(""));
  const after = escapeHtml(chars.slice(end).join(""));
  return `${before}<mark>${marked}</mark>${after}`;
}

/* ------------------------------------------------------------------ */
/* Registry evidence lookup                                            */
/* ------------------------------------------------------------------ */

/**
 * Best-effort lookup of the registry entry behind a diagnostic, for
 * the evidence pane. The reference text is split into a command path
 * (leading `/` stripped for slash commands; the executable token and
 * any option tokens dropped for CLI commands) and matched against
 * entries of the diagnostic's target (slash entries are checked
 * across all targets, mirroring the comparator). Returns `undefined`
 * when nothing matches — the normal case for an UNKNOWN diagnostic.
 */
export function findRegistryEntry(
  diagnostic: Diagnostic,
  entries: readonly RegistryEntry[],
): RegistryEntry | undefined {
  const tokens = diagnostic.reference.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return undefined;
  let path: string[];
  let kind: RegistryEntry["kind"];
  if (diagnostic.reference.trimStart().startsWith("/")) {
    kind = "slash-command";
    path = (tokens[0] as string).replace(/^\//, "").split("/");
  } else {
    kind = "cli-command";
    path = tokens.slice(1).filter((t) => !t.startsWith("-"));
  }
  const key = path.join("/");
  return entries.find(
    (e) =>
      e.kind === kind &&
      e.path.join("/") === key &&
      (diagnostic.targetId === undefined || e.targetId === diagnostic.targetId),
  );
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/** Render a whole `ScanReport` as a single self-contained HTML string. */
export function renderHtmlReport(
  report: ScanReport,
  options: HtmlReportOptions = {},
): string {
  const diagnostics = report.diagnostics;
  const snippets = normalizeSnippets(options.snippets);
  const entries = options.registryEntries ?? [];

  const files = groupDiagnosticsByFile(diagnostics);
  const ruleIds = uniqueRuleIds(diagnostics);
  const targetIds = uniqueTargetIds(diagnostics);

  const listHtml = files
    .map(([file, items]) => renderFileGroup(file, items, snippets))
    .join("\n");
  const detailHtml =
    diagnostics.length > 0
      ? renderDetail(diagnostics[0] as Diagnostic, snippets)
      : `<p class="empty">No diagnostics — every checked reference matched the registry.</p>`;
  const evidenceHtml =
    diagnostics.length > 0
      ? renderEvidence(diagnostics[0] as Diagnostic, entries)
      : `<p class="empty">No diagnostics to show evidence for.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DocCommandLint report — ${escapeHtml(report.toolVersion)}</title>
<style>${CSS}</style>
</head>
<body>
<header>
<h1>DocCommandLint report</h1>
<p class="subtitle">Offline single-file report — no external resources.</p>
<dl class="summary" aria-label="Scan summary">
<div><dt>Documents scanned</dt><dd id="summary-files">${report.filesScanned}</dd></div>
<div><dt>Command references</dt><dd id="summary-references">${report.referencesExtracted}</dd></div>
<div><dt>Errors</dt><dd id="summary-errors" class="sev-error">${report.metrics.errorCount}</dd></div>
<div><dt>Warnings</dt><dd id="summary-warnings" class="sev-warning">${report.metrics.warningCount}</dd></div>
<div><dt>Unverifiable</dt><dd id="summary-unverifiable" class="sev-info">${report.metrics.unverifiableCount}</dd></div>
</dl>
</header>

<section class="filters" aria-label="Filters">
<label>Severity
<select id="filter-severity" data-filter="severity">
<option value="all">All severities</option>
<option value="error">error</option>
<option value="warning">warning</option>
<option value="info">info</option>
</select></label>
<label>Rule
<select id="filter-rule" data-filter="ruleId">
<option value="all">All rules</option>
${ruleIds.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join("\n")}
</select></label>
<label>Target CLI
<select id="filter-target" data-filter="targetId">
<option value="all">All targets</option>
${targetIds.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("\n")}
</select></label>
<p id="filter-count" aria-live="polite">${diagnostics.length} diagnostic${diagnostics.length === 1 ? "" : "s"} shown</p>
</section>

<main>
<section class="pane list-pane" aria-label="Diagnostics by file">
<h2>Diagnostics by file</h2>
${diagnostics.length > 0 ? `<ul class="file-groups">${listHtml}</ul>` : `<p class="empty">No diagnostics.</p>`}
</section>

<section class="pane detail-pane" aria-label="Document snippet">
<h2>Document snippet</h2>
<div id="detail">${detailHtml}</div>
</section>

<aside class="pane evidence-pane" aria-label="Registry evidence">
<h2>Registry evidence</h2>
<div id="evidence">${evidenceHtml}</div>
</aside>
</main>

<footer>
<dl>
<div><dt>Report schema</dt><dd>${escapeHtml(report.schemaVersion)}</dd></div>
<div><dt>Scan time</dt><dd>${escapeHtml(report.scanTimestamp)}</dd></div>
<div><dt>Tool version</dt><dd>${escapeHtml(report.toolVersion)}</dd></div>
<div><dt>Config hash</dt><dd><code>${escapeHtml(report.configHash)}</code></dd></div>
</dl>
<p>Generated by DocCommandLint. This file works offline; it loads no remote fonts, scripts, icons or other resources.</p>
</footer>

<script>${SCRIPT}</script>
</body>
</html>
`;
}

/* ------------------------------------------------------------------ */
/* Internal helpers                                                    */
/* ------------------------------------------------------------------ */

function normalizeSnippets(
  snippets: HtmlReportOptions["snippets"],
): Map<string, string> {
  if (snippets === undefined) return new Map();
  if (snippets instanceof Map) return new Map(snippets);
  return new Map(Object.entries(snippets));
}

function groupDiagnosticsByFile(
  diagnostics: readonly Diagnostic[],
): Array<[string, Diagnostic[]]> {
  const groups = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    const list = groups.get(d.file);
    if (list === undefined) groups.set(d.file, [d]);
    else list.push(d);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, items]) => [
      file,
      [...items].sort(
        (a, b) => a.line - b.line || a.column - b.column,
      ),
    ]);
}

function uniqueRuleIds(diagnostics: readonly Diagnostic[]): string[] {
  return [...new Set(diagnostics.map((d) => d.ruleId))].sort();
}

function uniqueTargetIds(diagnostics: readonly Diagnostic[]): string[] {
  return [
    ...new Set(
      diagnostics
        .map((d) => d.targetId)
        .filter((t): t is string => t !== undefined),
    ),
  ].sort();
}

function renderFileGroup(
  file: string,
  items: Diagnostic[],
  snippets: Map<string, string>,
): string {
  const rows = items.map((d) => renderDiagnosticItem(d, snippets)).join("\n");
  return `<li class="file-group" data-file="${escapeHtml(file)}">
<button type="button" class="file-toggle" aria-expanded="true">${escapeHtml(file)} <span class="count">(${items.length})</span></button>
<ul class="diagnostics">${rows}</ul>
</li>`;
}

/**
 * One diagnostic list row. All fields the detail/evidence panes need
 * are carried as escaped `data-*` attributes, so the inline script
 * never has to parse embedded JSON (and untrusted document text can
 * never break out of an attribute).
 */
function renderDiagnosticItem(
  d: Diagnostic,
  snippets: Map<string, string>,
): string {
  const snippet = snippets.get(`${d.file}:${d.line}`);
  const snippetAttr =
    snippet === undefined
      ? ""
      : `\ndata-snippet="${escapeHtml(snippet)}"`;
  return `<li><button type="button" class="diagnostic sev-${d.severity}"${snippetAttr}
data-rule="${escapeHtml(d.ruleId)}"
data-severity="${escapeHtml(d.severity)}"
data-target="${escapeHtml(d.targetId ?? "")}"
data-file="${escapeHtml(d.file)}"
data-line="${d.line}"
data-column="${d.column}"
data-end-line="${d.endLine ?? ""}"
data-end-column="${d.endColumn ?? ""}"
data-reference="${escapeHtml(d.reference)}"
data-registry-version="${escapeHtml(d.registryVersion ?? "")}"
data-registry-source="${escapeHtml(d.registrySource ?? "")}"
data-registry-completeness="${escapeHtml(d.registryCompleteness)}"
data-confidence="${escapeHtml(d.confidence)}"
data-message="${escapeHtml(d.message)}"
><span class="sev">${escapeHtml(d.severity)}</span> <code class="rule">${escapeHtml(d.ruleId)}</code> <code class="ref">${escapeHtml(d.reference)}</code><span class="loc">${escapeHtml(d.file)}:${d.line}:${d.column}</span></button></li>`;
}

function snippetFor(
  d: Diagnostic,
  snippets: Map<string, string>,
): { html: string; note: string } {
  const lineText = snippets.get(`${d.file}:${d.line}`);
  if (lineText === undefined) {
    return {
      html: highlightSnippet(d.reference, 1, [...d.reference].length),
      note: "Source line is not embedded in this report; the reference text is shown as the snippet.",
    };
  }
  return {
    html: highlightSnippet(lineText, d.column, [...d.reference].length),
    note: "",
  };
}

function renderDetail(
  d: Diagnostic,
  snippets: Map<string, string>,
): string {
  const snippet = snippetFor(d, snippets);
  return `<dl class="detail-meta">
<div><dt>File</dt><dd><code>${escapeHtml(d.file)}</code></dd></div>
<div><dt>Line</dt><dd>${d.line}</dd></div>
<div><dt>Column</dt><dd>${d.column}</dd></div>
<div><dt>Rule</dt><dd><code>${escapeHtml(d.ruleId)}</code></dd></div>
<div><dt>Severity</dt><dd class="sev-${d.severity}">${escapeHtml(d.severity)}</dd></div>
<div><dt>Reference</dt><dd><code>${escapeHtml(d.reference)}</code></dd></div>
<div><dt>Message</dt><dd>${escapeHtml(d.message)}</dd></div>
</dl>
<pre class="snippet" aria-label="Source snippet, line ${d.line}"><span class="line-no">${d.line}</span> ${snippet.html}</pre>
${snippet.note !== "" ? `<p class="note">${escapeHtml(snippet.note)}</p>` : ""}`;
}

function renderEvidence(
  d: Diagnostic,
  entries: readonly RegistryEntry[],
): string {
  const entry = findRegistryEntry(d, entries);
  const rows: Array<[string, string]> = [
    ["Target CLI", d.targetId ?? "—"],
    ["Registry version", d.registryVersion ?? "—"],
    ["Registry source", d.registrySource ?? "—"],
    ["Registry completeness", d.registryCompleteness],
    ["Confidence", d.confidence],
  ];
  const meta = rows
    .map(
      ([k, v]) =>
        `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`,
    )
    .join("\n");
  let entryHtml: string;
  if (entry === undefined) {
    entryHtml = `<p class="note">No registry entry matches this reference${
      d.confidence === "confirmed" && d.ruleId.endsWith("UNKNOWN")
        ? " — that absence is the finding."
        : "."
    }</p>`;
  } else {
    const path = entry.path.length === 0 ? "(root command)" : entry.path.join(" ");
    const options = entry.options
      .map((o) => {
        const name = [o.long !== undefined ? `--${o.long}` : undefined, o.short !== undefined ? `-${o.short}` : undefined]
          .filter(Boolean)
          .join(" / ");
        return `<li><code>${escapeHtml(name)}</code>${o.takesValue === true ? " (takes a value)" : ""} <span class="muted">scope: ${escapeHtml(o.scopePath.length === 0 ? "(root)" : o.scopePath.join(" "))}</span></li>`;
      })
      .join("\n");
    entryHtml = `<dl>
<div><dt>Command path</dt><dd><code>${escapeHtml(path)}</code></dd></div>
<div><dt>Kind</dt><dd>${escapeHtml(entry.kind)}</dd></div>
<div><dt>Aliases</dt><dd>${entry.aliases.length > 0 ? entry.aliases.map((a) => `<code>${escapeHtml(a)}</code>`).join(", ") : "—"}</dd></div>
<div><dt>Entry version</dt><dd>${escapeHtml(entry.version ?? "—")}</dd></div>
<div><dt>Entry source</dt><dd>${escapeHtml(entry.sourceKind)}${entry.sourcePath !== undefined ? ` — ${escapeHtml(entry.sourcePath)}` : ""}</dd></div>
<div><dt>Entry completeness</dt><dd>${escapeHtml(entry.completeness)}</dd></div>
</dl>
<h3>Options</h3>
${entry.options.length > 0 ? `<ul class="options">${options}</ul>` : `<p class="note">This command defines no options.</p>`}`;
  }
  return `<dl class="evidence-meta">${meta}</dl>
<h3>Registry entry</h3>
${entryHtml}`;
}

/* ------------------------------------------------------------------ */
/* Inline CSS and script (no external resources)                       */
/* ------------------------------------------------------------------ */

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.5 system-ui, sans-serif; color: #1a1a1a; background: #f6f6f4; }
header { padding: 16px 24px; background: #1f2937; color: #fff; }
header h1 { margin: 0 0 4px; font-size: 20px; }
header .subtitle { margin: 0 0 12px; color: #d1d5db; }
.summary { display: flex; flex-wrap: wrap; gap: 12px; margin: 0; }
.summary div { background: #374151; border-radius: 6px; padding: 8px 14px; min-width: 110px; }
.summary dt { font-size: 12px; color: #d1d5db; }
.summary dd { margin: 0; font-size: 22px; font-weight: 700; }
.sev-error { color: #b91c1c; }
.sev-warning { color: #b45309; }
.sev-info { color: #1d4ed8; }
header .sev-error, header .sev-warning, header .sev-info { color: #fff; }
.filters { display: flex; flex-wrap: wrap; gap: 16px; align-items: end; padding: 12px 24px; background: #fff; border-bottom: 1px solid #e5e7eb; }
.filters label { font-weight: 600; font-size: 13px; }
.filters select { margin-left: 6px; padding: 4px 6px; }
#filter-count { margin: 0 0 0 auto; color: #4b5563; }
main { display: grid; grid-template-columns: 340px minmax(0, 1fr) 320px; gap: 12px; padding: 12px 24px; align-items: start; }
.pane { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; min-width: 0; }
.pane h2 { margin: 0 0 8px; font-size: 15px; }
.pane h3 { margin: 14px 0 6px; font-size: 13px; }
.file-groups, .diagnostics, .options { list-style: none; margin: 0; padding: 0; }
.file-group { margin-bottom: 8px; }
.file-toggle { width: 100%; text-align: left; background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 4px; padding: 6px 8px; font-weight: 700; cursor: pointer; }
.file-toggle .count { font-weight: 400; color: #4b5563; }
.diagnostic { display: block; width: 100%; text-align: left; background: none; border: none; border-bottom: 1px solid #f3f4f6; padding: 8px 4px; cursor: pointer; font: inherit; }
.diagnostic:hover, .diagnostic.selected { background: #eff6ff; }
.diagnostic .sev { display: inline-block; min-width: 52px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
.diagnostic.sev-error .sev { color: #b91c1c; }
.diagnostic.sev-warning .sev { color: #b45309; }
.diagnostic.sev-info .sev { color: #1d4ed8; }
.diagnostic .rule { font-weight: 700; }
.diagnostic .loc { display: block; color: #4b5563; font-size: 12px; }
.detail-meta, .evidence-meta { display: grid; gap: 4px; margin: 0 0 12px; }
.detail-meta div, .evidence-meta div { display: grid; grid-template-columns: 130px 1fr; gap: 8px; }
.detail-meta dt, .evidence-meta dt { font-weight: 600; color: #4b5563; }
.detail-meta dd, .evidence-meta dd { margin: 0; overflow-wrap: anywhere; }
.snippet { background: #111827; color: #f9fafb; border-radius: 6px; padding: 10px 12px; overflow-x: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.snippet .line-no { color: #9ca3af; margin-right: 8px; user-select: none; }
.snippet mark { background: #facc15; color: #111827; border-radius: 2px; padding: 0 1px; }
.note { color: #4b5563; font-size: 13px; }
.muted { color: #6b7280; font-size: 12px; }
.empty { color: #4b5563; }
footer { padding: 12px 24px 24px; color: #4b5563; font-size: 13px; }
footer dl { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 0 0 8px; }
footer dl div { display: flex; gap: 6px; }
footer dt { font-weight: 600; }
footer dd { margin: 0; }
@media (max-width: 1100px) { main { grid-template-columns: 1fr; } }
`;

/**
 * In-page behaviour: filtering and selection. Mirrors the pure
 * `diagnosticMatchesFilters` logic above, but works on the DOM
 * `data-*` attributes so no unescaped data ever enters the script.
 */
const SCRIPT = `
(function () {
  var filters = document.querySelectorAll("[data-filter]");
  var items = Array.prototype.slice.call(document.querySelectorAll(".diagnostic"));
  var count = document.getElementById("filter-count");
  var detail = document.getElementById("detail");
  var evidence = document.getElementById("evidence");

  function currentFilters() {
    var out = { severity: "all", ruleId: "all", targetId: "all" };
    filters.forEach(function (el) {
      out[el.getAttribute("data-filter")] = el.value;
    });
    return out;
  }

  function matches(el, f) {
    if (f.severity !== "all" && el.getAttribute("data-severity") !== f.severity) return false;
    if (f.ruleId !== "all" && el.getAttribute("data-rule") !== f.ruleId) return false;
    if (f.targetId !== "all" && el.getAttribute("data-target") !== f.targetId) return false;
    return true;
  }

  function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function highlight(lineText, column, length) {
    var chars = Array.from(lineText);
    var start = Math.min(Math.max(column - 1, 0), chars.length);
    var end = Math.min(start + Math.max(length, 0), chars.length);
    return esc(chars.slice(0, start).join("")) + "<mark>" + esc(chars.slice(start, end).join("")) + "</mark>" + esc(chars.slice(end).join(""));
  }

  function show(el) {
    items.forEach(function (it) { it.classList.toggle("selected", it === el); });
    var ref = el.getAttribute("data-reference") || "";
    var file = el.getAttribute("data-file") || "";
    var line = el.getAttribute("data-line") || "";
    var column = el.getAttribute("data-column") || "";
    var sev = el.getAttribute("data-severity") || "";
    var rule = el.getAttribute("data-rule") || "";
    var message = el.getAttribute("data-message") || "";
    var target = el.getAttribute("data-target") || "";
    var version = el.getAttribute("data-registry-version") || "";
    var source = el.getAttribute("data-registry-source") || "";
    var completeness = el.getAttribute("data-registry-completeness") || "";
    var confidence = el.getAttribute("data-confidence") || "";
    var snippet = el.getAttribute("data-snippet");
    var snippetHtml;
    var snippetNote;
    if (snippet !== null) {
      snippetHtml = highlight(snippet, parseInt(column, 10) || 1, Array.from(ref).length);
      snippetNote = "";
    } else {
      snippetHtml = highlight(ref, 1, Array.from(ref).length);
      snippetNote = '<p class="note">Source line is not embedded in this report; the reference text is shown as the snippet.</p>';
    }
    detail.innerHTML =
      '<dl class="detail-meta">' +
      "<div><dt>File</dt><dd><code>" + esc(file) + "</code></dd></div>" +
      "<div><dt>Line</dt><dd>" + esc(line) + "</dd></div>" +
      "<div><dt>Column</dt><dd>" + esc(column) + "</dd></div>" +
      "<div><dt>Rule</dt><dd><code>" + esc(rule) + "</code></dd></div>" +
      '<div><dt>Severity</dt><dd class="sev-' + esc(sev) + '">' + esc(sev) + "</dd></div>" +
      "<div><dt>Reference</dt><dd><code>" + esc(ref) + "</code></dd></div>" +
      "<div><dt>Message</dt><dd>" + esc(message) + "</dd></div>" +
      "</dl>" +
      '<pre class="snippet" aria-label="Source snippet, line ' + esc(line) + '"><span class="line-no">' + esc(line) + "</span> " +
      snippetHtml +
      "</pre>" +
      snippetNote;
    evidence.innerHTML =
      '<dl class="evidence-meta">' +
      "<div><dt>Target CLI</dt><dd>" + esc(target || "—") + "</dd></div>" +
      "<div><dt>Registry version</dt><dd>" + esc(version || "—") + "</dd></div>" +
      "<div><dt>Registry source</dt><dd>" + esc(source || "—") + "</dd></div>" +
      "<div><dt>Registry completeness</dt><dd>" + esc(completeness) + "</dd></div>" +
      "<div><dt>Confidence</dt><dd>" + esc(confidence) + "</dd></div>" +
      "</dl>" +
      "<h3>Registry entry</h3>" +
      '<p class="note">No registry entry matches this reference' +
      (confidence === "confirmed" && rule.slice(-7) === "UNKNOWN" ? " — that absence is the finding." : ".") +
      "</p>";
  }

  function applyFilters() {
    var f = currentFilters();
    var shown = 0;
    var selectedVisible = false;
    var firstVisible = null;
    items.forEach(function (el) {
      var ok = matches(el, f);
      el.closest("li").style.display = ok ? "" : "none";
      if (ok) {
        shown += 1;
        if (firstVisible === null) firstVisible = el;
        if (el.classList.contains("selected")) selectedVisible = true;
      }
    });
    document.querySelectorAll(".file-group").forEach(function (g) {
      var anyVisible = Array.prototype.some.call(
        g.querySelectorAll(".diagnostic"),
        function (el) { return el.closest("li").style.display !== "none"; }
      );
      g.style.display = anyVisible ? "" : "none";
    });
    count.textContent = shown + " diagnostic" + (shown === 1 ? "" : "s") + " shown";
    if (!selectedVisible) {
      if (firstVisible !== null) show(firstVisible);
      else { detail.innerHTML = '<p class="empty">No diagnostics match the current filters.</p>'; evidence.innerHTML = '<p class="empty">No diagnostics match the current filters.</p>'; }
    }
  }

  filters.forEach(function (el) { el.addEventListener("change", applyFilters); });
  document.querySelectorAll(".file-toggle").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var list = btn.parentElement.querySelector(".diagnostics");
      var open = list.style.display !== "none";
      list.style.display = open ? "none" : "";
      btn.setAttribute("aria-expanded", String(!open));
    });
  });
  items.forEach(function (el) { el.addEventListener("click", function () { show(el); }); });
  if (items.length > 0) items[0].classList.add("selected");
})();
`;
