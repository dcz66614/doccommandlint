/**
 * P043 DocCommandLint — scan pipeline and report output (T009).
 *
 * Runs the full scan (PROJECT_BOOK.md §4.1/§5.1):
 *
 *   read config → resolve documents → extract command references
 *   (T003/T004) → load registries (T005/T006/T007) → compare (T008)
 *   → check anchors (T008) → build the `doccommandlint.report/v1`
 *   report → write the requested formats.
 *
 * Exit codes (PROJECT_BOOK.md §4.2): 0 = scan ok, no deterministic
 * errors; 1 = deterministic errors found; 2 = config/input/schema
 * invalid; 3 = registry read failure or required target information
 * unavailable. Failures are reported as {@link ScanFailure} carrying
 * the exit code, so the CLI entry point only has to print the message
 * and exit with that code.
 *
 * Safety boundary: this module only reads files. It never executes,
 * spawns, or evaluates anything — including the documented commands
 * and `probeHelp`. A config with `probeHelp` enabled is not probed
 * here (probing is outside the T009 card); when no other registry
 * source exists for such a target its registry is `unknown`, so
 * unmatched references stay `UNVERIFIABLE` instead of being misjudged.
 * Since FIX-T013-R04 (ADR-003) that silent non-probing is warned
 * about: `runScan` reports one warning per target with `probeHelp`
 * enabled, the CLI prints it to stderr, and the table report carries
 * it too — probing is deliberately not implemented in this version,
 * so an enabled `probeHelp` must never look as if it ran.
 */

import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  computeConfigHash,
  loadConfigFile,
} from "../config/load.js";
import type {
  CommandRegistry,
  DocCommandLintConfig,
  RegistrySource,
  ScanReport,
  TargetConfig,
} from "../core/types.js";
import { checkAnchors } from "../docs/anchors.js";
import { extractDocument, type ExtractionResult } from "../docs/extract.js";
import {
  isSupportedDocumentFile,
  parseDocument,
  type ParsedDocument,
} from "../docs/markdown.js";
import { compareExtractionResult } from "../compare/commands.js";
import {
  emptyRegistry,
  normalizeRegistry,
} from "../registry/normalize.js";
import {
  parseHelpSnapshot,
  parsedHelpToRegistry,
} from "../registry/help-parser.js";
import { loadManifestFile as loadManifest } from "../registry/manifest.js";
import { loadGeminiRegistry } from "../registry/adapters/gemini.js";
import { loadOpenCodeRegistry } from "../registry/adapters/opencode.js";
import {
  buildScanReport,
  serializeReport,
  validateReport,
} from "../report/json.js";
import { formatTerminalReport } from "../report/terminal.js";
import type { HtmlReportOptions } from "../report/html.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_REGISTRY_UNAVAILABLE,
  exitCodeForReport,
  type ExitCode,
  type HtmlReportRenderer,
  type ReportFormat,
} from "../report/types.js";

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

/** A scan failure that maps directly onto a CLI exit code. */
export class ScanFailure extends Error {
  readonly exitCode: ExitCode;
  constructor(exitCode: ExitCode, message: string) {
    super(message);
    this.name = "ScanFailure";
    this.exitCode = exitCode;
  }
}

/* ------------------------------------------------------------------ */
/* Request / outcome                                                   */
/* ------------------------------------------------------------------ */

/** What the CLI passes into the scan pipeline. */
export interface ScanRequest {
  /** Working directory the command runs in. */
  cwd: string;
  /** Explicit config path (absolute or relative to `cwd`). */
  configPath?: string;
  /** Explicit scan paths from the command line (replaces config globs). */
  paths: string[];
  /** Requested output formats, in the order given. */
  formats: ReportFormat[];
  /** Output target (absolute or relative to `cwd`). */
  out?: string;
}

/** The result of a finished scan. */
export interface ScanOutcome {
  report: ScanReport;
  exitCode: ExitCode;
  /**
   * HTML-only extras (T012 wiring, T010 `HtmlReportOptions`): the
   * source lines of every scanned file, keyed `"file:line"`, plus the
   * full registry entries loaded for the scan. The `ScanReport`
   * itself is unchanged — it carries no source lines — so these ride
   * alongside it and are only consumed by the HTML renderer.
   */
  htmlOptions: HtmlReportOptions;
  /**
   * Non-fatal warnings about the run itself (FIX-T013-R04): one entry
   * per target whose config enables `probeHelp`. Probing is not
   * implemented in this version (ADR-003), so the warning says so
   * explicitly instead of letting the enabled setting look effective.
   * The CLI prints these to stderr and the table report carries them;
   * they never change the exit code. Empty when nothing needs warning.
   */
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Format parsing                                                      */
/* ------------------------------------------------------------------ */

const KNOWN_FORMATS: readonly string[] = ["table", "json", "html"];

/**
 * Parse a `--format` value (`table`, `json`, `table,json,html`, …)
 * into a de-duplicated format list. Unknown names are an input error
 * (exit 2).
 */
export function parseFormats(value: string): ReportFormat[] {
  const seen = new Set<ReportFormat>();
  const formats: ReportFormat[] = [];
  for (const part of value.split(",")) {
    const name = part.trim().toLowerCase();
    if (name === "") continue;
    if (!(KNOWN_FORMATS as readonly string[]).includes(name)) {
      throw new ScanFailure(
        EXIT_INVALID_INPUT,
        `unknown report format ${JSON.stringify(part.trim())} (expected one of: table, json, html)`,
      );
    }
    const format = name as ReportFormat;
    if (!seen.has(format)) {
      seen.add(format);
      formats.push(format);
    }
  }
  if (formats.length === 0) {
    throw new ScanFailure(
      EXIT_INVALID_INPUT,
      "no report format given (expected one of: table, json, html)",
    );
  }
  return formats;
}

/* ------------------------------------------------------------------ */
/* Document discovery (glob expansion, no dependency)                  */
/* ------------------------------------------------------------------ */

/** Directories never descended into while scanning for documents. */
const SKIP_SCAN_DIRS = new Set(["node_modules", ".git"]);

function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] as string;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        // `**/` matches zero or more directories; bare `**` anything.
        if (glob[i + 2] === "/") {
          out += "(?:[^/]+/)*";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  out += "$";
  return new RegExp(out);
}

function hasGlobChars(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?") || pattern.includes("[");
}

/** Recursively collect `.md` / `.mdx` files under a directory. */
async function walkDocumentFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (SKIP_SCAN_DIRS.has(entry.name)) continue;
      found.push(...(await walkDocumentFiles(full)));
    } else if (entry.isFile() && isSupportedDocumentFile(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

function toPosix(p: string): string {
  return p.split(path.sep).join(path.posix.sep);
}

/**
 * Resolve one pattern against `baseDir`: a literal file, a literal
 * directory (walked recursively), or a glob. Returns absolute paths.
 * A literal path that does not exist is an input error (exit 2).
 */
async function expandPattern(
  pattern: string,
  baseDir: string,
): Promise<string[]> {
  const abs = path.isAbsolute(pattern)
    ? path.resolve(pattern)
    : path.resolve(baseDir, pattern);
  if (!hasGlobChars(pattern)) {
    let info;
    try {
      info = await stat(abs);
    } catch {
      throw new ScanFailure(
        EXIT_INVALID_INPUT,
        `no such file or directory: ${pattern}`,
      );
    }
    if (info.isDirectory()) return walkDocumentFiles(abs);
    if (info.isFile()) {
      if (!isSupportedDocumentFile(abs)) {
        throw new ScanFailure(
          EXIT_INVALID_INPUT,
          `unsupported document file: ${pattern} (expected .md or .mdx)`,
        );
      }
      return [abs];
    }
    throw new ScanFailure(
      EXIT_INVALID_INPUT,
      `not a file or directory: ${pattern}`,
    );
  }
  // Glob: walk from the longest literal directory prefix of the
  // pattern, then match the relative posix path.
  const absPattern = path.isAbsolute(pattern)
    ? path.resolve(pattern)
    : path.resolve(baseDir, pattern);
  const segments = absPattern.split(path.sep);
  let cut = segments.length;
  for (let i = 0; i < segments.length; i += 1) {
    if (hasGlobChars(segments[i] as string)) {
      cut = i;
      break;
    }
  }
  const walkBase = segments.slice(0, cut).join(path.sep) || path.sep;
  const relPattern = toPosix(segments.slice(cut).join(path.sep));
  const all = await walkDocumentFiles(walkBase);
  const regex = globToRegExp(relPattern);
  return all.filter((file) =>
    regex.test(toPosix(path.relative(walkBase, file))),
  );
}

/**
 * Resolve the document set: explicit CLI paths win over the config
 * `documents` globs; otherwise the config globs are used. Paths are
 * returned absolute, sorted and de-duplicated.
 */
export async function resolveDocumentFiles(
  config: DocCommandLintConfig,
  configDir: string,
  cliPaths: readonly string[],
  cwd: string,
): Promise<string[]> {
  const patterns =
    cliPaths.length > 0
      ? cliPaths.map((p) => ({ pattern: p, base: cwd }))
      : config.documents.map((p) => ({ pattern: p, base: configDir }));
  const found: string[] = [];
  for (const { pattern, base } of patterns) {
    found.push(...(await expandPattern(pattern, base)));
  }
  const unique = [...new Set(found.map((f) => path.resolve(f)))];
  unique.sort();
  return unique;
}

/* ------------------------------------------------------------------ */
/* Registry loading                                                    */
/* ------------------------------------------------------------------ */

function weakestCompleteness(
  values: readonly CommandRegistry["completeness"][],
): CommandRegistry["completeness"] {
  if (values.length === 0) return "unknown";
  if (values.every((v) => v === "complete")) return "complete";
  if (values.some((v) => v === "unknown")) return "unknown";
  return "partial";
}

async function loadHelpSnapshotFragment(
  target: TargetConfig,
  snapshotPath: string,
  commandPath: string[] | undefined,
  configDir: string,
): Promise<CommandRegistry> {
  const abs = path.resolve(configDir, snapshotPath);
  let text: string;
  try {
    text = await readFile(abs, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ScanFailure(
      EXIT_REGISTRY_UNAVAILABLE,
      `cannot read help snapshot ${snapshotPath} for target ${JSON.stringify(target.id)}: ${reason}`,
    );
  }
  const parsed = parseHelpSnapshot(
    text,
    commandPath === undefined ? {} : { commandPath },
  );
  return parsedHelpToRegistry(parsed, target.id, {
    sourcePath: snapshotPath,
  });
}

/**
 * Load and merge one target's registry from every source its config
 * names: explicit manifest, help snapshot(s), and its adapter
 * (gemini / opencode / generic). A manifest or help snapshot that
 * cannot be read is exit 3; an adapter that cannot see its source
 * reports `unknown`/`partial` through its own fragment (never a throw,
 * except OpenCode's unreadable source root, which is exit 3).
 */
export async function loadTargetRegistry(
  target: TargetConfig,
  configDir: string,
): Promise<CommandRegistry> {
  const fragments: CommandRegistry[] = [];
  let version: string | undefined;

  if (target.registryManifest !== undefined) {
    const abs = path.resolve(configDir, target.registryManifest);
    const loaded = await loadManifest(abs);
    if (!loaded.ok) {
      throw new ScanFailure(
        EXIT_REGISTRY_UNAVAILABLE,
        `cannot read registry manifest ${target.registryManifest} for target ${JSON.stringify(target.id)}: ${loaded.errors.join("; ")}`,
      );
    }
    fragments.push(loaded.value);
    version = loaded.value.version;
  }

  if (target.helpSnapshot !== undefined) {
    fragments.push(
      await loadHelpSnapshotFragment(
        target,
        target.helpSnapshot,
        undefined,
        configDir,
      ),
    );
  }
  for (const ref of target.helpSnapshots ?? []) {
    fragments.push(
      await loadHelpSnapshotFragment(
        target,
        ref.path,
        ref.commandPath,
        configDir,
      ),
    );
  }

  if (target.adapter === "gemini") {
    const sourceRoot =
      target.sourceRoot === undefined
        ? configDir
        : path.resolve(configDir, target.sourceRoot);
    fragments.push(
      await loadGeminiRegistry({ ...target, sourceRoot }),
    );
  } else if (target.adapter === "opencode") {
    if (target.sourceRoot === undefined) {
      throw new ScanFailure(
        EXIT_REGISTRY_UNAVAILABLE,
        `target ${JSON.stringify(target.id)} uses the opencode adapter but has no sourceRoot configured; the required target information is unavailable`,
      );
    }
    const sourceRoot = path.resolve(configDir, target.sourceRoot);
    try {
      // FIX-R3 P1-R3-01: the target's declared version selects the
      // pinned builtin list (an undeclared/unpinned version uses the
      // fail-closed union and records no pin).
      fragments.push(
        await loadOpenCodeRegistry(sourceRoot, { version: target.version }),
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ScanFailure(
        EXIT_REGISTRY_UNAVAILABLE,
        `cannot read opencode source root for target ${JSON.stringify(target.id)}: ${reason}`,
      );
    }
  }
  // "generic" contributes nothing beyond manifest / help snapshots.

  if (fragments.length === 0) return emptyRegistry(target.id);

  const claimed = weakestCompleteness(
    fragments.map((f) => f.completeness),
  );
  // A complete claim survives only when some fragment actually claims
  // it; otherwise the weakest fragment claim is the ceiling. The
  // normalizer only ever downgrades from here.
  const completeness =
    fragments.some((f) => f.completeness === "complete")
      ? "complete"
      : claimed;
  try {
    const { registry } = normalizeRegistry(target.id, fragments, {
      completeness,
      version,
    });
    return registry;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ScanFailure(
      EXIT_REGISTRY_UNAVAILABLE,
      `cannot build registry for target ${JSON.stringify(target.id)}: ${reason}`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* The scan                                                            */
/* ------------------------------------------------------------------ */

/**
 * Run a full scan and return the report plus its exit code. Throws
 * {@link ScanFailure} (exit 2 or 3) for invalid config/input or
 * unavailable registries. Does not write any output files — see
 * {@link writeScanOutputs}.
 */
export async function runScan(request: ScanRequest): Promise<ScanOutcome> {
  const configPath = path.resolve(
    request.cwd,
    request.configPath ?? ".doccommandlint.json",
  );
  const configDir = path.dirname(configPath);
  const loadedConfig = await loadConfigFile(configPath);
  if (!loadedConfig.ok) {
    throw new ScanFailure(
      EXIT_INVALID_INPUT,
      `invalid config ${path.relative(request.cwd, configPath) || configPath}: ${loadedConfig.errors.join("; ")}`,
    );
  }
  const config = loadedConfig.value;

  // FIX-T013-R04 / ADR-003: `probeHelp` is accepted by the config
  // schema but probing is not implemented in this version — the
  // executable is never started. Warn once per target that enables
  // it, so the setting can never be mistaken for an active probe.
  // The frozen report schema (T002) has no warnings field, so the
  // warning rides on the outcome: the CLI prints it to stderr and
  // the table report carries it (see `writeScanOutputs`).
  const warnings: string[] = [];
  for (const target of config.targets) {
    if (
      target.probeHelp !== undefined &&
      target.probeHelp !== false
    ) {
      warnings.push(
        `target ${JSON.stringify(target.id)}: probeHelp is enabled, but this version does not run --help probing (ADR-003): the configured executable is never started, and this target's registry is built only from its manifest, help snapshots and adapter, so unmatched references stay UNVERIFIABLE`,
      );
    }
  }

  const files = await resolveDocumentFiles(
    config,
    configDir,
    request.paths,
    request.cwd,
  );
  if (files.length === 0) {
    throw new ScanFailure(
      EXIT_INVALID_INPUT,
      request.paths.length > 0
        ? `no documents matched the given paths: ${request.paths.join(", ")}`
        : `no documents matched the configured globs: ${config.documents.join(", ")}`,
    );
  }

  const registries: CommandRegistry[] = [];
  for (const target of config.targets) {
    registries.push(await loadTargetRegistry(target, configDir));
  }

  const diagnostics: import("../core/types.js").Diagnostic[] = [];
  const documents: ParsedDocument[] = [];
  const snippets = new Map<string, string>();
  let referencesExtracted = 0;
  for (const file of files) {
    const rel = toPosix(path.relative(configDir, file));
    const text = await readFile(file, "utf8");
    // T012: keep every source line for the HTML snippet pane
    // (`"file:line"` keys match `Diagnostic.file` + `Diagnostic.line`).
    text.split("\n").forEach((lineText, index) => {
      snippets.set(`${rel}:${index + 1}`, lineText);
    });
    const doc = parseDocument(text, rel);
    documents.push(doc);
    const result: ExtractionResult = extractDocument(
      text,
      rel,
      config.targets,
    );
    referencesExtracted += result.references.length;
    diagnostics.push(
      ...compareExtractionResult(result, registries, {
        suppressions: config.suppressions,
      }),
    );
  }

  if (config.anchors.enabled) {
    diagnostics.push(
      ...checkAnchors(documents, {
        scope: config.anchors.scope,
        suppressions: config.suppressions,
      }),
    );
  }

  const registrySources: RegistrySource[] = [];
  const seenSources = new Set<string>();
  for (const registry of registries) {
    for (const source of registry.sources) {
      const key = JSON.stringify(source);
      if (!seenSources.has(key)) {
        seenSources.add(key);
        registrySources.push({ ...source });
      }
    }
  }

  const report = buildScanReport({
    configHash: computeConfigHash(config),
    targets: config.targets.map((t) => t.id),
    registrySources,
    filesScanned: files.length,
    referencesExtracted,
    diagnostics,
    scanRoot: configDir,
  });
  const validated = validateReport(report);
  if (!validated.ok) {
    // A report that fails its own frozen schema is a bug in this tool,
    // not in the user's input — but there is no other exit code for an
    // unusable run, so it surfaces as exit 2 with the schema errors.
    throw new ScanFailure(
      EXIT_INVALID_INPUT,
      `internal error: generated report failed validation: ${validated.errors.join("; ")}`,
    );
  }
  return {
    report,
    exitCode: exitCodeForReport(report),
    // T012: full registry entries for the HTML evidence pane.
    htmlOptions: {
      snippets,
      registryEntries: registries.flatMap((r) => r.commands),
    },
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* Output writing                                                      */
/* ------------------------------------------------------------------ */

/** Escape text for the placeholder HTML renderer. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Placeholder HTML renderer, used only when `src/report/html.ts`
 * (`renderHtmlReport`) cannot be loaded. It produces a valid
 * single-file offline page (no external resources, all content
 * escaped) with the summary and the diagnostics, plus a banner saying
 * it is a placeholder. The real T010 renderer is loaded by
 * {@link loadHtmlRenderer} whenever it exists; T012 threads the
 * `HtmlReportOptions` (snippets + registry entries) through to it.
 * The `HtmlReportRenderer` interface in `src/report/types.ts` is the
 * contract both sides implement.
 */
export function renderPlaceholderHtml(report: ScanReport): string {
  const rows = report.diagnostics
    .map(
      (d) =>
        `<tr><td>${escapeHtml(d.severity)}</td><td>${escapeHtml(d.ruleId)}</td>` +
        `<td>${escapeHtml(d.file)}:${d.line}:${d.column}</td>` +
        `<td>${escapeHtml(d.reference)}</td><td>${escapeHtml(d.message)}</td></tr>`,
    )
    .join("\n");
  return [
    "<!DOCTYPE html>",
    '<html lang="en"><head><meta charset="utf-8">',
    "<title>DocCommandLint report (placeholder)</title>",
    "<style>body{font-family:sans-serif}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px 8px;text-align:left}</style>",
    "</head><body>",
    "<h1>DocCommandLint report</h1>",
    "<p><strong>Placeholder HTML report — the T010 offline HTML renderer is not integrated yet.</strong></p>",
    `<p>${escapeHtml(formatSummaryLineForHtml(report))}</p>`,
    `<p>toolVersion: ${escapeHtml(report.toolVersion)} · schemaVersion: ${escapeHtml(report.schemaVersion)} · scanTimestamp: ${escapeHtml(report.scanTimestamp)} · configHash: ${escapeHtml(report.configHash)}</p>`,
    "<table><thead><tr><th>severity</th><th>rule</th><th>location</th><th>reference</th><th>message</th></tr></thead>",
    `<tbody>${rows}</tbody></table>`,
    "</body></html>",
    "",
  ].join("\n");
}

function formatSummaryLineForHtml(report: ScanReport): string {
  const { errorCount, warningCount, unverifiableCount } = report.metrics;
  return (
    `${report.filesScanned} file(s), ${report.referencesExtracted} reference(s) — ` +
    `${errorCount} error(s), ${warningCount} warning(s), ${unverifiableCount} unverifiable`
  );
}

/**
 * Load the T010 HTML renderer when it exists. A dynamic import is
 * used so the scan pipeline keeps working while T010 is still being
 * built in parallel; the fallback is {@link renderPlaceholderHtml}.
 */
export async function loadHtmlRenderer(): Promise<HtmlReportRenderer> {
  try {
    const mod = (await import("../report/html.js")) as unknown as {
      renderHtmlReport?: unknown;
    };
    if (typeof mod.renderHtmlReport === "function") {
      return mod as unknown as HtmlReportRenderer;
    }
  } catch {
    // html.ts not present yet — fall through to the placeholder.
  }
  return { renderHtmlReport: renderPlaceholderHtml };
}

/** Sink for terminal output (stdout by default; injectable in tests). */
export type OutputWriter = (text: string) => void;

/**
 * Write the requested formats for a finished report.
 *
 * - `table` always goes to the writer (stdout).
 * - `json` goes to the writer when no `--out` is given; with `--out`
 *   it goes to that file when `json` is the only format, otherwise to
 *   `<out>/doccommandlint.json`.
 * - `html` requires `--out <dir>` and is written to
 *   `<out>/report.html` (exit 2 without `--out`).
 *
 * Directories are created as needed. Only the user-specified output
 * location is written to.
 */
export async function writeScanOutputs(
  report: ScanReport,
  formats: readonly ReportFormat[],
  out: string | undefined,
  cwd: string,
  writeStdout: OutputWriter,
  // T012: HTML-only extras (source lines + registry entries); when
  // omitted the HTML renderer falls back to report-only rendering.
  htmlOptions?: HtmlReportOptions,
  // FIX-T013-R04: run warnings (e.g. probeHelp enabled but not
  // implemented). They are printed into the table report stream so
  // the report itself carries the trace; the CLI also prints them to
  // stderr. The frozen JSON report schema carries no warnings field,
  // so JSON output does not embed them.
  warnings: readonly string[] = [],
): Promise<void> {
  const outAbs =
    out === undefined ? undefined : path.resolve(cwd, out);
  if (formats.includes("table")) {
    for (const warning of warnings) {
      writeStdout(`warning: ${warning}\n`);
    }
    writeStdout(formatTerminalReport(report));
  }
  if (formats.includes("json")) {
    const json = serializeReport(report);
    if (outAbs === undefined) {
      writeStdout(json);
    } else if (formats.length === 1) {
      await mkdir(path.dirname(outAbs), { recursive: true });
      await writeFile(outAbs, json, "utf8");
    } else {
      await mkdir(outAbs, { recursive: true });
      await writeFile(path.join(outAbs, "doccommandlint.json"), json, "utf8");
    }
  }
  if (formats.includes("html")) {
    if (outAbs === undefined) {
      throw new ScanFailure(
        EXIT_INVALID_INPUT,
        "--format html requires --out <dir>",
      );
    }
    const renderer = await loadHtmlRenderer();
    await mkdir(outAbs, { recursive: true });
    await writeFile(
      path.join(outAbs, "report.html"),
      renderer.renderHtmlReport(report, htmlOptions),
      "utf8",
    );
  }
}
