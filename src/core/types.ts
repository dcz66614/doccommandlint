/**
 * P043 DocCommandLint — frozen core types (T002).
 *
 * This file is the single TypeScript source of truth for the three frozen
 * contracts:
 *
 * - `doccommandlint.config/v1`   (PROJECT_BOOK.md §6.1, IMPLEMENTATION_PLAN.md §4.1)
 * - `doccommandlint.registry/v1` (PROJECT_BOOK.md §5.3, IMPLEMENTATION_PLAN.md §4.2)
 * - `doccommandlint.report/v1`   (PROJECT_BOOK.md §6.3/§7.2, IMPLEMENTATION_PLAN.md §4.3)
 *
 * Runtime validation lives in `src/config/schemas.ts` (zod). Every zod
 * schema there is annotated `z.ZodType<T>` against the matching interface
 * in this file, so the two cannot drift apart without a type error.
 *
 * Frozen means frozen: later tasks must not add fields here without an ADR
 * that bumps the affected contract version.
 */

/** Contract identifiers (used as JSON Schema `$id`). */
export const CONFIG_CONTRACT_ID = "doccommandlint.config/v1";
export const REGISTRY_CONTRACT_ID = "doccommandlint.registry/v1";
export const REPORT_CONTRACT_ID = "doccommandlint.report/v1";

/** How completely a registry covers its target's commands. */
export type RegistryCompleteness = "complete" | "partial" | "unknown";

/** Kind of a single registry entry. */
export type RegistryEntryKind = "cli-command" | "slash-command";

/**
 * Which slash-command scope an entry or a coverage claim belongs to
 * (FIX-R1 P1-R1-02).
 *
 * - `"custom"`: project-defined slash commands (e.g. OpenCode
 *   `.opencode/commands/*.md` and `opencode.json` `commands`).
 * - `"builtin"`: the target's built-in TUI slash commands (e.g.
 *   OpenCode `/init`, `/help`), which no project-tree adapter can
 *   enumerate and which must be supplemented by a help snapshot or an
 *   explicit manifest.
 */
export type SlashCommandScope = "custom" | "builtin";

/**
 * Version anchor for a `knownBuiltinNames` list (FIX-R2 P1-R2-01).
 *
 * The list is NOT a hand-curated guess: it is derived from one pinned
 * upstream source, and this pin says which one. A registry that
 * carries a pin claims its built-in names cover the pinned upstream
 * version — every built-in in that source is either in the list or
 * handled UNVERIFIABLE by another rule. A registry with no pin makes
 * no version claim. When upstream ships a newer version than the pin,
 * the list may miss new built-ins (a document referencing one could be
 * misreported UNKNOWN); the pin makes that staleness explicit instead
 * of silent, and the list must be re-derived and re-pinned.
 */
export interface BuiltinCoveragePin {
  /** Upstream version the list was derived from, e.g. `"2.5.0"`. */
  pinnedVersion: string;
  /** Upstream source, e.g. `"anomalyco/opencode"`. */
  source: string;
  /** Retrieval date (UTC), e.g. `"2026-12-10"`. */
  retrieved: string;
  /** Tag commit the tarball was downloaded from (FIX-R3 P2-R3-04). */
  tagCommit: string;
  /** SHA-256 of the downloaded tag tarball (FIX-R3 P2-R3-04). */
  tarballSha256: string;
}

/**
 * Per-scope slash-command coverage of one registry (FIX-R1 P1-R1-02).
 *
 * The registry's overall `completeness` is the weakest claim over all
 * scopes, but a scope may be complete on its own: the OpenCode adapter
 * enumerates the whole project custom-command scope, so `custom` is
 * `"complete"` while `builtin` stays `"partial"`. A slash reference
 * that matches no entry can then be judged per scope — UNKNOWN when
 * the custom scope is complete and the reference is not a known
 * built-in name, UNVERIFIABLE when it could be an uncovered built-in.
 *
 * `knownBuiltinNames` lists first-segment names of the target's
 * built-in TUI slash commands (aliases included). Only consulted when
 * `builtin` is not `"complete"`. The list is version-anchored: see
 * `builtinCoverage` (FIX-R2 P1-R2-01, FIX-R3 P1-R3-01). A slash reference
 * whose first segment is in this list may be a built-in the registry does
 * not cover, so it can never be UNKNOWN from this registry alone — even
 * when the custom scope is complete. When the target version is pinned,
 * the list is that version's list (proven complete across TUI + server +
 * app — FIX-R4 P1-R4-01), so `builtin` is `"complete"` and an unmatched
 * reference whose name is in no list of that version IS deterministically
 * UNKNOWN. When the version is unknown or not pinned, the list is the
 * fail-closed union across all pinned versions (plus explicitly marked
 * legacy names) and `builtinCoverage` is absent — and `builtin` is
 * `"partial"`, so the comparator reports every unmatched slash reference
 * UNVERIFIABLE, never UNKNOWN (FIX-R4 P1-R4-02; the union is
 * positive-only: a name outside it may still be a built-in of the true
 * unpinned version). Re-derive and re-pin the list whenever a new
 * upstream version needs support.
 */
export interface SlashScopeCoverage {
  /** Completeness of the project custom-command enumeration. */
  custom: RegistryCompleteness;
  /** Completeness of the built-in command coverage. */
  builtin: RegistryCompleteness;
  /**
   * First-segment names known to be built-in TUI slash commands
   * (aliases included). Only consulted when `builtin` is not
   * `"complete"`.
   */
  knownBuiltinNames?: string[];
  /**
   * Version anchor for `knownBuiltinNames` (FIX-R2 P1-R2-01).
   * Absent when the list makes no version claim.
   */
  builtinCoverage?: BuiltinCoveragePin;
}

/** Where one registry entry was read from. */
export type RegistrySourceKind =
  | "source-ast"
  | "help-snapshot"
  | "manifest"
  | "opencode-config";

/**
 * One CLI option, pinned to the command scope it belongs to.
 *
 * `scopePath` is the command path the option is valid for (empty array =
 * the target's root command). Options must never be flattened across
 * subcommands: an option listed on a parent command does not apply to a
 * child command unless the child's own entry lists it with the child's
 * scopePath.
 */
export interface RegistryOption {
  /** Long option name without leading dashes, e.g. "help". */
  long?: string;
  /** Short option name without leading dash, e.g. "h". */
  short?: string;
  /** True when the option takes a value (`--output <file>`). */
  takesValue?: boolean;
  /** Command path this option belongs to. */
  scopePath: string[];
}

/**
 * One command in a registry (PROJECT_BOOK.md §5.3).
 *
 * `sourcePath` is optional: a manifest entry always carries one, but an
 * adapter may legitimately record an entry whose exact source file is not
 * known (it must then say so via `completeness`, never by guessing).
 */
export interface RegistryEntry {
  targetId: string;
  version?: string;
  kind: RegistryEntryKind;
  /** Subcommand path, e.g. ["config", "list"]; [] is the root command. */
  path: string[];
  aliases: string[];
  options: RegistryOption[];
  sourceKind: RegistrySourceKind;
  completeness: RegistryCompleteness;
  sourcePath?: string;
  /**
   * Which slash-command scope this entry belongs to (FIX-R1 P1-R1-02).
   * Only meaningful for `kind: "slash-command"`. Set by producers
   * that know the scope (the OpenCode adapter marks its entries
   * `"custom"`); unset when the producer does not know — manifest and
   * help-snapshot entries carry no scope, and the comparator then
   * falls back to the registry's overall completeness for them.
   */
  scope?: SlashCommandScope;
}

/** One recorded source a registry was built from. */
export interface RegistrySource {
  kind: RegistrySourceKind;
  /** Relative path of the source file, when there is one. */
  path?: string;
  /** Free-form note, e.g. why a source contributed nothing. */
  detail?: string;
}

/**
 * A whole target registry (IMPLEMENTATION_PLAN.md §4.2).
 *
 * Completeness is per registry, not a global boolean: a registry may be
 * `complete` for one target while another target's registry is `partial`
 * or `unknown`. Only a `complete` scope may yield deterministic
 * "does not exist" diagnostics; anything else yields UNVERIFIABLE.
 */
export interface CommandRegistry {
  schemaVersion: 1;
  targetId: string;
  version?: string;
  completeness: RegistryCompleteness;
  commands: RegistryEntry[];
  sources: RegistrySource[];
  /**
   * Per-scope slash-command coverage (FIX-R1 P1-R1-02). Unset when no
   * fragment declares it — then every slash decision falls back to
   * the registry's overall `completeness`, exactly as before this
   * fix. When set, `completeness` stays the weakest claim over all
   * scopes (it is never upgraded by a complete scope), and the
   * comparator uses the per-scope values for slash references.
   */
  slashScopeCoverage?: SlashScopeCoverage;
}

/** Which adapter reads a target's registry. */
export type AdapterKind = "gemini" | "opencode" | "generic";

/**
 * Optional `--help` probing (PROJECT_BOOK.md §10.1).
 *
 * Probing is off unless the user explicitly enables it. When enabled, the
 * tool may only start the configured absolute executable path with the
 * fixed argument list `["--help"]` — never any documented command, never
 * any other argument. `probeHelp: false` and omitting the field are
 * equivalent (both mean "off").
 */
export interface ProbeHelpConfig {
  enabled: true;
  /** Absolute path to the target executable. Relative paths are rejected. */
  executablePath: string;
  fixedArgs: ["--help"];
}

export type ProbeHelp = false | ProbeHelpConfig;

/** One per-subcommand `--help` snapshot file. */
export interface HelpSnapshotRef {
  /** Subcommand path the snapshot belongs to, e.g. ["config", "list"]. */
  commandPath: string[];
  /** Path to the snapshot file, relative to the config file's directory. */
  path: string;
}

/** One configured CLI target (IMPLEMENTATION_PLAN.md §4.1). */
export interface TargetConfig {
  id: string;
  executable: string;
  aliases?: string[];
  adapter: AdapterKind;
  sourceRoot?: string;
  /**
   * Target version of the upstream tool the project is written against
   * (FIX-R3 P1-R3-01), e.g. OpenCode "1.1.54" / "1.19.1" / "2.5.0".
   * Asserted by the person who writes the config — the adapter does not
   * detect it from the project tree. When present and matching a pinned
   * version, the adapter uses that version's builtin list; when absent
   * or not pinned, it uses the fail-closed union across all pinned
   * versions and makes no version claim. Omitting it never changes a
   * verdict to UNKNOWN for a possibly-built-in name.
   */
  version?: string;
  /** Single `--help` snapshot file for the root command. */
  helpSnapshot?: string;
  /** Per-subcommand `--help` snapshot files. */
  helpSnapshots?: HelpSnapshotRef[];
  /** Explicit `doccommandlint.registry/v1` manifest file. */
  registryManifest?: string;
  probeHelp?: ProbeHelp;
}

/** Local anchor (fragment) checking configuration. */
export interface AnchorConfig {
  enabled: boolean;
  /**
   * "repository" checks fragments against headings anywhere in the scanned
   * repository; "file" only against headings in the same file.
   * Defaults to "repository" when omitted.
   */
  scope?: "repository" | "file";
}

export type DiagnosticRuleId =
  | "DCL-CMD-UNKNOWN"
  | "DCL-OPTION-UNKNOWN"
  | "DCL-SLASH-UNKNOWN"
  | "DCL-ANCHOR-MISSING"
  | "DCL-REGISTRY-INCOMPLETE"
  | "DCL-PARSE-UNSUPPORTED"
  | "DCL-IGNORED";

export type DiagnosticSeverity = "error" | "warning" | "info";

/** "confirmed" = proven against a complete registry; anything else is "unverifiable". */
export type DiagnosticConfidence = "confirmed" | "unverifiable";

/**
 * One explicit suppression (IMPLEMENTATION_PLAN.md §4.1, T008).
 *
 * `reason` is always required. At least one selector (`ruleId`, `file`,
 * `reference`, `targetId`) must be present: a suppression with no selector
 * would silently silence everything and is rejected.
 */
export interface Suppression {
  ruleId?: DiagnosticRuleId;
  /** Glob pattern or exact relative path of the file(s) to suppress. */
  file?: string;
  /** Exact reference text to suppress, e.g. "/shells". */
  reference?: string;
  targetId?: string;
  reason: string;
}

/**
 * The whole tool configuration (`doccommandlint.config/v1`).
 *
 * All paths (`documents` globs, `sourceRoot`, `helpSnapshot`,
 * `registryManifest`, suppression `file`) are relative to the config
 * file's directory unless they are absolute.
 */
export interface DocCommandLintConfig {
  schemaVersion: 1;
  documents: string[];
  targets: TargetConfig[];
  anchors: AnchorConfig;
  suppressions: Suppression[];
}

/** Where a command reference came from in a document. */
export type CommandReferenceKind = "cli" | "slash";

/** One option token as written in a document reference. */
export interface CommandReferenceOption {
  /** Option token as written, e.g. "--help" or "-h". */
  name: string;
  /** Value after "=" or the following token, when present. */
  value?: string;
}

/**
 * One command reference extracted from a document (PROJECT_BOOK.md §5.1).
 *
 * Produced by the extractor (T004) and consumed by the comparator (T008).
 * Line/column are 1-based. `file` is relative to the scan root.
 * For kind "slash", `commandPath` holds the slash segments without the
 * leading "/", e.g. "/shells" becomes ["shells"]; `executable` is unset.
 */
export interface CommandReference {
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  /** Exact source text of the reference. */
  raw: string;
  kind: CommandReferenceKind;
  /** Executable token, e.g. "gemini" (kind "cli" only). */
  executable?: string;
  /** Subcommand path after the executable; slash segments for kind "slash". */
  commandPath: string[];
  options: CommandReferenceOption[];
  /** Resolved target id, when the executable mapped to a configured target. */
  targetId?: string;
}

/**
 * One diagnostic (IMPLEMENTATION_PLAN.md §4.3).
 *
 * `registryCompleteness` + `confidence` are the anti-false-positive core:
 * a diagnostic may only claim `confidence: "confirmed"` when the
 * registry scope it was checked against is `complete`. Anything checked
 * against a `partial`/`unknown` registry must be `unverifiable`.
 */
export interface Diagnostic {
  ruleId: DiagnosticRuleId;
  severity: DiagnosticSeverity;
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  /** The reference text the diagnostic is about, e.g. "/shells". */
  reference: string;
  targetId?: string;
  registryVersion?: string;
  registryCompleteness: RegistryCompleteness;
  registrySource?: string;
  confidence: DiagnosticConfidence;
  message: string;
}

/**
 * Report counters. Precision/recall are only ever set when the scan ran
 * against golden-labelled test data (PROJECT_BOOK.md §6.3); production
 * scans must leave them unset rather than present scan results as
 * precision/recall.
 */
export interface ReportMetrics {
  errorCount: number;
  warningCount: number;
  infoCount: number;
  unverifiableCount: number;
  precision?: number;
  recall?: number;
}

/**
 * The machine-readable scan report (`doccommandlint.report/v1`,
 * PROJECT_BOOK.md §6.3).
 *
 * Note the report's `schemaVersion` is the string "doccommandlint.report/v1"
 * (PROJECT_BOOK.md §7.2), while config and registry use the number 1.
 * Paths in the report are relative to the scan root; the report must never
 * contain absolute paths outside the scanned directory.
 */
export interface ScanReport {
  schemaVersion: "doccommandlint.report/v1";
  toolVersion: string;
  /** ISO 8601 UTC timestamp of the scan. */
  scanTimestamp: string;
  /** Lowercase hex SHA-256 of the canonical (key-sorted) config JSON. */
  configHash: string;
  /** Ids of the targets that were scanned. */
  targets: string[];
  registrySources: RegistrySource[];
  filesScanned: number;
  referencesExtracted: number;
  diagnostics: Diagnostic[];
  metrics: ReportMetrics;
}
