/**
 * P043 DocCommandLint — command / option / slash comparison (T008).
 *
 * Turns T004 `CommandReference`s (and `ExtractionResult.unverifiable`
 * lines) into `Diagnostic`s by comparing them against T005–T007
 * `CommandRegistry`s (PROJECT_BOOK.md §5.4/§5.5, IMPLEMENTATION_PLAN.md
 * §5 T008).
 *
 * The anti-false-positive core (PROJECT_BOOK.md §5.4, plan §0 item 5):
 * only a `complete` scope may yield a deterministic `UNKNOWN` error.
 * When the registry is `partial`/`unknown` — or missing entirely for
 * the reference's target — an unmatched reference yields exactly one
 * `DCL-REGISTRY-INCOMPLETE` (info, `confidence: "unverifiable"`), never
 * a deterministic `UNKNOWN` error. "Scope" is per slash-command scope
 * since FIX-R1 P1-R1-02, as corrected by FIX-R4 P1-R4-02: a registry
 * whose overall completeness is `partial` may still have a `complete`
 * custom slash-command scope (the OpenCode adapter enumerates it
 * exhaustively) AND a `complete` built-in slash-command scope (when
 * the target version is pinned and its builtin list is proven
 * complete) — and only then is a slash reference that matches no
 * entry and is not a known built-in name deterministically UNKNOWN.
 * A reference that could be an uncovered built-in stays UNVERIFIABLE.
 *
 * Matching rules:
 *
 * - The executable was already mapped to a target by the extractor
 *   (T004); non-target CLIs never reach this module. A `cli` reference
 *   is checked against the registry of its own `targetId` only.
 * - Subcommand paths match token-by-token against registry entries.
 *   An entry alias replaces the name at its own path position
 *   (`config` with alias `cfg` matches both `["cfg"]` and
 *   `["cfg", "list"]`), matching the help-parser's entry semantics. A reference that is a strict prefix of a known
 *   entry path names a command group: it is known, but it has no entry
 *   of its own, so its options cannot be scope-checked (see below).
 * - `--flag=value` is split on `=` before matching (the extractor
 *   already does this; the split is repeated defensively). Tokens after
 *   `--` never reach this module as options (the extractor stops
 *   option parsing there). Long and short spellings match the same
 *   option id: `--help` and `-h` both match an option with
 *   `long: "help", short: "h"`. Combined short flags (`-hv`) are
 *   expanded per character.
 * - Options are only ever checked against the entry for the deepest
 *   matched command path, using that entry's own `options` list
 *   (`scopePath` always equals the entry's `path`, enforced by
 *   T005). An option valid on one subcommand is never valid on another.
 *   The effective completeness for an option check is
 *   `min(registry.completeness, entry.completeness)` — a `partial`
 *   entry cannot prove an option absent even inside a registry that
 *   claims `complete`. Slash references are exempt: a slash command
 *   takes free-text arguments, not options, so a matched slash
 *   reference never gets an option check (FIX-T013-R02).
 * - Slash commands match `name` and `aliases` after stripping the
 *   leading `/`. A slash reference carries no `targetId` (T004), so it
 *   is checked against the slash entries of every registry supplied.
 *   Matching is registry-aware longest-prefix (FIX-R1 P1-R1-01): the
 *   longest prefix of the extracted path that matches a registered
 *   slash command is the command, and the remaining tokens are its
 *   parameters — but only when the matched command is a proven leaf
 *   (no registered subcommands) with complete effective coverage. A
 *   trailing token after a grouped command sits in subcommand
 *   position: an unregistered one is `UNKNOWN` on a complete registry
 *   (the golden corpus labels `/memory delete`, `/chat delete`,
 *   `/session delete` and `/team delete` unknown-slash), never silently
 *   treated as a parameter. A match in any registry is enough for the
 *   reference to be valid; `UNVERIFIABLE` in any registry beats
 *   `UNKNOWN` (fail-closed). It is `UNKNOWN` only when every supplied
 *   registry rules the reference out — either because the registry is
 *   `complete` overall, or (FIX-R1 P1-R1-02) because its custom
 *   slash-command scope is `complete` and the reference's first
 *   segment is not a known built-in name. A reference that could be an
 *   uncovered built-in is `UNVERIFIABLE`, never `UNKNOWN`.
 * - History examples / explicitly deprecated content: the frozen
 *   `CommandReference` (T002) carries no deprecated/history marker, so
 *   this module cannot recognise them from the reference itself. They
 *   are covered by explicit suppressions (see `applySuppressions`),
 *   never by guessing from the reference text.
 * - `ExtractionResult.unverifiable` lines (complex shell the extractor
 *   refused to restore, T004 deviation) become `DCL-PARSE-UNSUPPORTED`
 *   (info, `confidence: "unverifiable"`). They are never upgraded to
 *   an error and never dropped.
 *
 * Safety boundary: this module only reads strings. It never executes,
 * spawns, or evaluates anything.
 */

import type {
  CommandReference,
  CommandRegistry,
  Diagnostic,
  DiagnosticConfidence,
  DiagnosticRuleId,
  DiagnosticSeverity,
  RegistryCompleteness,
  RegistryEntry,
  Suppression,
} from "../core/types.js";
import type {
  ExtractionResult,
  ExtractionUnsupported,
} from "../docs/extract.js";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

/** Options for the comparator. */
export interface CompareOptions {
  /**
   * Explicit suppressions (T002 `Suppression`, `reason` always
   * required). A diagnostic matching a suppression is replaced by a
   * `DCL-IGNORED` (info) diagnostic carrying the suppression reason.
   */
  suppressions?: Suppression[];
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

/**
 * Compare command references against the supplied registries.
 *
 * `registries` holds one `CommandRegistry` per target; a `cli`
 * reference is checked against the registry whose `targetId` equals
 * the reference's `targetId`, a `slash` reference against all of them.
 * Diagnostics come out in input order (one reference may yield more
 * than one diagnostic, e.g. two unknown options).
 */
export function compareReferences(
  references: readonly CommandReference[],
  registries: readonly CommandRegistry[],
  options: CompareOptions = {},
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const ref of references) {
    diagnostics.push(...compareOneReference(ref, registries));
  }
  return applySuppressions(diagnostics, options.suppressions ?? []);
}

/**
 * Compare a whole extraction result: references as in
 * {@link compareReferences}, plus one `DCL-PARSE-UNSUPPORTED`
 * diagnostic per `unverifiable` line.
 */
export function compareExtractionResult(
  result: ExtractionResult,
  registries: readonly CommandRegistry[],
  options: CompareOptions = {},
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const ref of result.references) {
    diagnostics.push(...compareOneReference(ref, registries));
  }
  for (const item of result.unverifiable) {
    diagnostics.push(unsupportedToDiagnostic(item));
  }
  return applySuppressions(diagnostics, options.suppressions ?? []);
}

/**
 * Turn one `ExtractionUnsupported` line into a `DCL-PARSE-UNSUPPORTED`
 * diagnostic. Always info / `unverifiable`: the line could not be
 * restored, so nothing about it may be claimed with certainty.
 */
export function unsupportedToDiagnostic(
  item: ExtractionUnsupported,
): Diagnostic {
  return {
    ruleId: "DCL-PARSE-UNSUPPORTED",
    severity: "info",
    file: item.file,
    line: item.line,
    column: item.column,
    endLine: item.endLine,
    endColumn: item.endColumn,
    reference: item.raw,
    registryCompleteness: "unknown",
    confidence: "unverifiable",
    message:
      `Command syntax is outside the supported subset (${item.reason}) ` +
      `and cannot be verified: ${item.message}`,
  };
}

/* ------------------------------------------------------------------ */
/* Suppressions                                                        */
/* ------------------------------------------------------------------ */

/**
 * True when `suppression` selects `diagnostic`: every selector the
 * suppression sets must match. A suppression with no selector at all
 * never matches (the schema rejects it; this is the defensive half).
 * `file` is an exact path or a glob (`*`, `?`, `**`).
 */
export function suppressionMatches(
  suppression: Suppression,
  diagnostic: Diagnostic,
): boolean {
  let selected = false;
  if (suppression.ruleId !== undefined) {
    selected = true;
    if (suppression.ruleId !== diagnostic.ruleId) return false;
  }
  if (suppression.file !== undefined) {
    selected = true;
    if (!matchesFilePattern(suppression.file, diagnostic.file)) return false;
  }
  if (suppression.reference !== undefined) {
    selected = true;
    if (suppression.reference !== diagnostic.reference) return false;
  }
  if (suppression.targetId !== undefined) {
    selected = true;
    if (suppression.targetId !== diagnostic.targetId) return false;
  }
  return selected;
}

/**
 * Replace every diagnostic matched by any suppression with a
 * `DCL-IGNORED` (info) diagnostic that keeps the original's position,
 * reference, target and registry fields and records the suppression
 * reason. `DCL-IGNORED` diagnostics themselves are never re-matched.
 */
export function applySuppressions(
  diagnostics: readonly Diagnostic[],
  suppressions: readonly Suppression[],
): Diagnostic[] {
  if (suppressions.length === 0) return [...diagnostics];
  return diagnostics.map((diagnostic) => {
    const hit = suppressions.find((s) =>
      suppressionMatches(s, diagnostic),
    );
    if (hit === undefined) return diagnostic;
    return {
      ruleId: "DCL-IGNORED",
      severity: "info",
      file: diagnostic.file,
      line: diagnostic.line,
      column: diagnostic.column,
      endLine: diagnostic.endLine,
      endColumn: diagnostic.endColumn,
      reference: diagnostic.reference,
      targetId: diagnostic.targetId,
      registryVersion: diagnostic.registryVersion,
      registryCompleteness: diagnostic.registryCompleteness,
      registrySource: diagnostic.registrySource,
      confidence: diagnostic.confidence,
      message:
        `Suppressed ${diagnostic.ruleId}: ${hit.reason}`,
    };
  });
}

/**
 * Minimal glob matcher for suppression `file` patterns: `**` matches
 * any characters (including `/`), `*` matches any characters except
 * `/`, `?` matches one character except `/`. Anything else matches
 * literally (an exact path is just a glob with no wildcards).
 */
export function matchesFilePattern(pattern: string, file: string): boolean {
  let regex = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] as string;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        regex += ".*";
        i += 1;
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  regex += "$";
  return new RegExp(regex).test(file);
}

/* ------------------------------------------------------------------ */
/* One reference                                                       */
/* ------------------------------------------------------------------ */

function compareOneReference(
  ref: CommandReference,
  registries: readonly CommandRegistry[],
): Diagnostic[] {
  if (ref.kind === "slash") {
    return compareSlashReference(ref, registries);
  }
  return compareCliReference(ref, registries);
}

/* ------------------------------------------------------------------ */
/* CLI references                                                      */
/* ------------------------------------------------------------------ */

function compareCliReference(
  ref: CommandReference,
  registries: readonly CommandRegistry[],
): Diagnostic[] {
  const registry =
    ref.targetId === undefined
      ? undefined
      : registries.find((r) => r.targetId === ref.targetId);
  if (registry === undefined) {
    // No registry for this target at all: nothing can be confirmed.
    return [
      registryIncompleteDiagnostic(ref, "unknown", undefined,
        ref.targetId === undefined
          ? "No target is configured for this reference, so the command cannot be verified against any registry."
          : `No registry was supplied for target ${JSON.stringify(ref.targetId)}, so the command cannot be verified.`),
    ];
  }

  const index = buildCommandIndex(registry, "cli-command");
  const exact = index.get(ref.commandPath.join("/"));
  if (exact !== undefined) {
    return checkOptions(ref, registry, exact);
  }

  if (isStrictPrefixOfKnownPath(ref.commandPath, index)) {
    // The reference names a command group that exists (a longer entry
    // starts with this path) but has no entry of its own, so there is
    // no option scope to check its options against.
    if (ref.options.length === 0) return [];
    return [
      registryIncompleteDiagnostic(ref, registry.completeness, registry,
        `Command path ${formatPath(ref.commandPath)} names a command group ` +
          `with no registry entry of its own, so its options cannot be verified against any scope.`),
    ];
  }

  if (registry.completeness === "complete") {
    return [
      {
        ruleId: "DCL-CMD-UNKNOWN",
        severity: "error",
        file: ref.file,
        line: ref.line,
        column: ref.column,
        endLine: ref.endLine,
        endColumn: ref.endColumn,
        reference: ref.raw,
        targetId: registry.targetId,
        registryVersion: registry.version,
        registryCompleteness: "complete",
        registrySource: registrySourceLabel(registry),
        confidence: "confirmed",
        message:
          `Command ${formatPath(ref.commandPath)} is not present in the ` +
          `complete registry for target ${JSON.stringify(registry.targetId)} ` +
          `(checked ${registry.commands.length} command entries).`,
      },
    ];
  }
  return [
    registryIncompleteDiagnostic(ref, registry.completeness, registry,
      `Command ${formatPath(ref.commandPath)} was not found, but the ` +
        `registry for target ${JSON.stringify(registry.targetId)} is ` +
        `${registry.completeness}, so its absence cannot be confirmed.`),
  ];
}

/* ------------------------------------------------------------------ */
/* Slash references                                                    */
/* ------------------------------------------------------------------ */

/**
 * One registry's verdict on a slash reference (FIX-R1 P1-R1-01).
 * `unknown` carries the longest matched prefix (if any) so the
 * diagnostic can say which subcommand is missing; `unverifiable`
 * carries a specific explanation when the reference extends a known
 * command whose coverage is incomplete, and `null` for the plain
 * "not found in a partial registry" case.
 */
type SlashRegistryVerdict =
  | { kind: "valid" }
  | {
      kind: "unknown";
      matchedPrefix: string[] | null;
      nextToken: string | null;
    }
  | { kind: "unverifiable"; detail: string | null };

/**
 * Effective slash completeness for one entry in one registry (FIX-R1
 * P1-R1-02): when the registry records per-scope slash coverage and
 * the entry carries a scope tag, the scope's completeness governs — a
 * custom entry under the OpenCode adapter's complete custom scope is
 * fully covered even though the registry overall is partial for
 * built-ins. Entries without a scope tag (manifest / help-snapshot)
 * fall back to the registry's overall completeness, as before.
 */
function slashEntryCompleteness(
  registry: CommandRegistry,
  entry: RegistryEntry,
): RegistryCompleteness {
  const coverage = registry.slashScopeCoverage;
  if (coverage === undefined) return registry.completeness;
  if (entry.scope === "custom") return coverage.custom;
  if (entry.scope === "builtin") return coverage.builtin;
  return registry.completeness;
}

/**
 * True when the reference's first segment names a built-in command the
 * registry does not cover (FIX-R1 P1-R1-02): such a reference may be a
 * real built-in, so it can never be UNKNOWN from this registry alone.
 * Only consulted for registries that declare slash scope coverage.
 */
function isKnownBuiltinName(
  registry: CommandRegistry,
  firstSegment: string,
): boolean {
  return (
    registry.slashScopeCoverage?.knownBuiltinNames?.includes(
      firstSegment,
    ) ?? false
  );
}

/**
 * Classify one slash reference against one registry's slash index:
 * longest-prefix matching over the alias-expanded index keys.
 *
 * - The full path matches an entry: the command is known (`valid`).
 * - A proper prefix matches an entry: the remaining tokens are
 *   parameters only when the matched command is a proven leaf — no
 *   registered subcommands under it, and complete effective coverage
 *   (`min(scope, entry)`; a partial entry cannot prove it has no
 *   unrecorded subcommands). Otherwise the first remaining token sits
 *   in subcommand position: `unknown` when the effective coverage is
 *   complete, `unverifiable` when it is not.
 * - No prefix matches: `unverifiable` when the first segment names a
 *   known built-in the registry does not cover; `unknown` when the
 *   registry is complete overall, or when BOTH its custom and built-in
 *   slash-command scopes are complete (FIX-R1 P1-R1-02 as corrected by
 *   FIX-R4 P1-R4-02 — the custom enumeration is exhaustive AND the
 *   built-in list is proven complete for the pinned version, so a
 *   non-built-in name cannot hide anywhere); `unverifiable` otherwise
 *   (in particular when only the custom scope is complete and the
 *   built-in scope is partial: the name may be a built-in of an
 *   unpinned version).
 *
 * A bare group prefix (no entry of its own, only longer paths under
 * it) deliberately does not match: naming a group with no trailing
 * tokens keeps the previous behaviour (no exact entry, so `unknown`
 * on a complete registry). Only trailing tokens after a matched
 * command change meaning under this fix.
 */
function classifySlashInRegistry(
  path: string[],
  registry: CommandRegistry,
  index: Map<string, RegistryEntry>,
): SlashRegistryVerdict {
  for (let len = path.length; len >= 1; len -= 1) {
    const key = path.slice(0, len).join("/");
    const entry = index.get(key);
    if (entry === undefined) continue;
    if (len === path.length) return { kind: "valid" };
    const effective = minCompleteness(
      slashEntryCompleteness(registry, entry),
      entry.completeness,
    );
    if (effective !== "complete") {
      const coverage =
        slashEntryCompleteness(registry, entry) !== "complete"
          ? entry.scope !== undefined
            ? `the ${entry.scope} slash-command scope for target ${JSON.stringify(registry.targetId)} is ${slashEntryCompleteness(registry, entry)}`
            : `the registry for target ${JSON.stringify(registry.targetId)} is ${registry.completeness}`
          : `the entry for /${key} is ${entry.completeness}`;
      return {
        kind: "unverifiable",
        detail:
          `Slash command /${path.join("/")} extends known slash command ` +
          `/${key}, but ${coverage}, so ${JSON.stringify(path[len] as string)} ` +
          `cannot be confirmed a positional argument rather than an unrecorded subcommand.`,
      };
    }
    if (isStrictPrefixOfKnownPath(path.slice(0, len), index)) {
      // The matched command groups subcommands, so the next token is
      // in subcommand position — not a parameter. Exception: when the
      // matched command's first segment is also a known built-in name,
      // the next token could be a subcommand of the built-in (whose
      // scope is uncovered), so the subcommand cannot be ruled out.
      if (isKnownBuiltinName(registry, path[0] as string)) {
        return {
          kind: "unverifiable",
          detail:
            `Slash command /${path.join("/")} extends /${path.slice(0, len).join("/")}, ` +
            `whose first segment is also a known built-in command name, ` +
            `but the built-in slash-command scope for target ` +
            `${JSON.stringify(registry.targetId)} is ` +
            `${registry.slashScopeCoverage?.builtin ?? "unknown"}, so ` +
            `${JSON.stringify(path[len] as string)} cannot be confirmed absent.`,
        };
      }
      // FIX-R4 P1-R4-02: the subcommand judgement is sound only when
      // the built-in scope is proven complete. When a registry declares
      // slash-scope coverage with a partial built-in scope, the first
      // segment could itself be a built-in of an unpinned version whose
      // subcommand the trailing token is — so the trailing token cannot
      // be ruled out. Registries without slash-scope coverage (a
      // user-supplied complete manifest) fall back to overall
      // completeness, already established by `effective === "complete"`.
      if (
        registry.slashScopeCoverage !== undefined &&
        registry.slashScopeCoverage.builtin !== "complete"
      ) {
        return {
          kind: "unverifiable",
          detail:
            `Slash command /${path.join("/")} extends /${path.slice(0, len).join("/")}, ` +
            `but the built-in slash-command scope for target ` +
            `${JSON.stringify(registry.targetId)} is ` +
            `${registry.slashScopeCoverage.builtin}, so ` +
            `${JSON.stringify(path[len] as string)} cannot be confirmed absent.`,
        };
      }
      return {
        kind: "unknown",
        matchedPrefix: path.slice(0, len),
        nextToken: path[len] as string,
      };
    }
    // Leaf command: the remaining tokens are free-text parameters.
    return { kind: "valid" };
  }
  if (isKnownBuiltinName(registry, path[0] as string)) {
    return {
      kind: "unverifiable",
      detail:
        `Slash command /${path.join("/")} names known built-in command ` +
        `/${path[0] as string}, but the built-in slash-command scope ` +
        `for target ${JSON.stringify(registry.targetId)} is ` +
        `${registry.slashScopeCoverage?.builtin ?? "unknown"}, so its ` +
        `presence cannot be confirmed.`,
    };
  }
  if (registry.slashScopeCoverage?.custom === "complete") {
    // FIX-R4 P1-R4-02: the custom enumeration is exhaustive, but that
    // alone does NOT prove the reference absent — the built-in scope
    // must also be proven complete. When the built-in scope is partial
    // (an unversioned/unpinned OpenCode target, whose known-built-in
    // list is only the fail-closed union across a few pinned versions),
    // the reference may be a built-in of the true target version, so it
    // is UNVERIFIABLE, never UNKNOWN. Only when BOTH scopes are
    // complete (a pinned target: custom enumeration exhaustive AND
    // builtin list proven complete) is UNKNOWN sound. This is the
    // judgement premise GPT R4 required: "not in the union" does not
    // prove "not in the real target version's registry".
    if (registry.slashScopeCoverage.builtin === "complete") {
      return { kind: "unknown", matchedPrefix: null, nextToken: null };
    }
    return {
      kind: "unverifiable",
      detail:
        `Slash command /${path.join("/")} is not in the complete custom ` +
        `slash-command scope for target ${JSON.stringify(registry.targetId)}, ` +
        `but the built-in slash-command scope is ${registry.slashScopeCoverage.builtin}, ` +
        `so it could still be a built-in command of the target's version.`,
    };
  }
  if (registry.completeness !== "complete") {
    return { kind: "unverifiable", detail: null };
  }
  return { kind: "unknown", matchedPrefix: null, nextToken: null };
}

function compareSlashReference(
  ref: CommandReference,
  registries: readonly CommandRegistry[],
): Diagnostic[] {
  // A slash reference carries no targetId: it is checked against the
  // slash entries of every supplied registry. A match in any registry
  // is enough for the reference to be valid; UNVERIFIABLE in any
  // registry beats UNKNOWN (fail-closed: a partial registry may hold
  // the command, or an unrecorded subcommand under a matched prefix).
  let unknownDetail: {
    matchedPrefix: string[] | null;
    nextToken: string | null;
  } | null = null;
  let unverifiableDetail: string | null = null;
  let sawUnknown = false;
  let sawUnverifiable = false;
  for (const registry of registries) {
    const index = buildCommandIndex(registry, "slash-command");
    const verdict = classifySlashInRegistry(
      ref.commandPath,
      registry,
      index,
    );
    if (verdict.kind === "valid") {
      // The slash command is known. Its trailing tokens are free-text
      // arguments, not options — slash commands have no option model
      // (the extractor records none), so no option check runs here
      // (FIX-T013-R02). A `--flag` after a slash command must never
      // become a deterministic DCL-OPTION-UNKNOWN error.
      return [];
    }
    if (verdict.kind === "unverifiable") {
      sawUnverifiable = true;
      if (unverifiableDetail === null) {
        unverifiableDetail = verdict.detail;
      }
    } else {
      sawUnknown = true;
      if (unknownDetail === null) {
        unknownDetail = {
          matchedPrefix: verdict.matchedPrefix,
          nextToken: verdict.nextToken,
        };
      }
    }
  }

  // A registry's "unknown" verdict is already sound per scope: it
  // ruled the reference out either from a complete overall registry
  // or from a registry whose custom AND built-in slash-command scopes
  // are both complete (FIX-R1 P1-R1-02 as corrected by FIX-R4
  // P1-R4-02), where the reference is not a known built-in name.
  // So UNKNOWN needs no separate all-complete check — only that every
  // registry said "unknown" and none said "unverifiable"
  // (fail-closed: any registry that could still hold the command
  // wins).
  if (sawUnknown && !sawUnverifiable && registries.length > 0) {
    const single = registries.length === 1 ? registries[0] : undefined;
    const allOverallComplete = registries.every(
      (r) => r.completeness === "complete",
    );
    // When the reference extends a known grouped command, name the
    // missing subcommand so the diagnostic says what is unknown.
    const groupDetail =
      unknownDetail?.matchedPrefix !== null &&
      unknownDetail?.matchedPrefix !== undefined &&
      unknownDetail.nextToken !== null
        ? ` (/${unknownDetail.matchedPrefix.join("/")} is a known slash ` +
          `command, but it has no ${JSON.stringify(unknownDetail.nextToken)} subcommand.)`
        : "";
    return [
      {
        ruleId: "DCL-SLASH-UNKNOWN",
        severity: "error",
        file: ref.file,
        line: ref.line,
        column: ref.column,
        endLine: ref.endLine,
        endColumn: ref.endColumn,
        reference: ref.raw,
        targetId: single?.targetId,
        registryVersion: single?.version,
        registryCompleteness: "complete",
        registrySource:
          single !== undefined
            ? registrySourceLabel(single)
            : registries
                .map((r) => registrySourceLabel(r))
                .filter((s): s is string => s !== undefined)
                .join("; ") || undefined,
        confidence: "confirmed",
        message:
          `Slash command /${ref.commandPath.join("/")} is not present in ` +
          (allOverallComplete
            ? "the complete slash registry"
            : "the complete custom slash-command scope") +
          (registries.length > 1
            ? ` (checked targets ${registries.map((r) => r.targetId).join(", ")}).`
            : ` for target ${JSON.stringify(registries[0]?.targetId)}.`) +
          (allOverallComplete
            ? ""
            : " The registry overall is partial, but the built-in scope " +
              "is complete for the pinned target version and this reference " +
              "is not a known built-in name, so the complete custom scope rules it out.") +
          groupDetail,
      },
    ];
  }

  // At least one registry is partial/unknown (or none was supplied),
  // or some registry could not rule the trailing tokens out as
  // unrecorded subcommands: the slash command might live in the
  // unrecorded part.
  const weakest = weakestCompleteness(
    registries.map((r) => r.completeness),
  );
  return [
    registryIncompleteDiagnostic(ref, weakest, undefined,
      unverifiableDetail ??
        `Slash command /${ref.commandPath.join("/")} was not found, but ` +
          (registries.length === 0
            ? "no registry was supplied, so its absence cannot be confirmed."
            : `at least one registry is ${weakest}, so its absence cannot be confirmed.`)),
  ];
}

/* ------------------------------------------------------------------ */
/* Options, scoped to one entry                                        */
/* ------------------------------------------------------------------ */

/**
 * Check a reference's options against one matched entry's own options.
 * Only runs when the command itself is known. The effective
 * completeness is the weaker of the registry's and the entry's: a
 * `partial` entry cannot prove an option absent.
 */
function checkOptions(
  ref: CommandReference,
  registry: CommandRegistry,
  entry: RegistryEntry,
): Diagnostic[] {
  if (ref.options.length === 0) return [];
  const effective = minCompleteness(registry.completeness, entry.completeness);
  if (effective !== "complete") {
    return [
      registryIncompleteDiagnostic(ref, effective, registry,
        `Command ${formatPath(ref.commandPath)} is known, but its option ` +
          `set is ${effective}, so an option not listed here cannot be confirmed absent.`),
    ];
  }

  const diagnostics: Diagnostic[] = [];
  for (const option of ref.options) {
    for (const unknown of unknownOptionNames(option.name, entry)) {
      diagnostics.push({
        ruleId: "DCL-OPTION-UNKNOWN",
        severity: "error",
        file: ref.file,
        line: ref.line,
        column: ref.column,
        endLine: ref.endLine,
        endColumn: ref.endColumn,
        reference: ref.raw,
        targetId: registry.targetId,
        registryVersion: registry.version,
        registryCompleteness: "complete",
        registrySource: registrySourceLabel(registry),
        confidence: "confirmed",
        message:
          `Option ${unknown} is not defined for command ` +
          `${formatPath(ref.commandPath) || "(root)"} in the complete ` +
          `registry for target ${JSON.stringify(registry.targetId)}.`,
      });
    }
  }
  return diagnostics;
}

/**
 * Unknown option spellings in one reference option token, e.g.
 * `["--bogus"]` or `["-z"]` for a combined `-xz` where only `x` is
 * known. Returns `[]` when the token is fully known. The token's
 * `=value` part (if any) is stripped before matching.
 */
function unknownOptionNames(
  token: string,
  entry: RegistryEntry,
): string[] {
  const longs = new Set(
    entry.options
      .map((o) => o.long)
      .filter((l): l is string => l !== undefined),
  );
  const shorts = new Set(
    entry.options
      .map((o) => o.short)
      .filter((s): s is string => s !== undefined),
  );

  if (token.startsWith("--")) {
    const name = token.slice(2).split("=", 1)[0] as string;
    return longs.has(name) ? [] : [`--${name}`];
  }
  if (token.startsWith("-") && token.length > 1) {
    const body = token.slice(1).split("=", 1)[0] as string;
    // A single short flag, or a bundle of them (`-hv`).
    const unknown: string[] = [];
    for (const ch of body) {
      if (!shorts.has(ch)) unknown.push(`-${ch}`);
    }
    return unknown;
  }
  // Not an option token at all: nothing to check.
  return [];
}

/* ------------------------------------------------------------------ */
/* Registry index                                                      */
/* ------------------------------------------------------------------ */

/**
 * Index of one registry's entries of one kind, keyed by path. Each
 * entry contributes its canonical path plus alias-expanded keys: an
 * alias names the command at its own path position, so it expands at
 * every segment (`config` with alias `cfg` makes both `cfg` and
 * `cfg/list` match). The root entry (`path: []`) keys as `""`.
 */
function buildCommandIndex(
  registry: CommandRegistry,
  kind: "cli-command" | "slash-command",
): Map<string, RegistryEntry> {
  const entries = registry.commands.filter((e) => e.kind === kind);
  // Aliases owned by each canonical path (an alias names the command
  // at that path, e.g. `config` owns `cfg`).
  const aliasesByPath = new Map<string, string[]>();
  for (const entry of entries) {
    aliasesByPath.set(entry.path.join("/"), [...entry.aliases]);
  }
  const index = new Map<string, RegistryEntry>();
  for (const entry of entries) {
    // Expand aliases segment by segment: at each position, the segment
    // may be the canonical name or any alias of the entry at that
    // prefix path.
    let keys = [""];
    for (let i = 0; i < entry.path.length; i += 1) {
      const prefix = entry.path.slice(0, i + 1).join("/");
      const segment = entry.path[i] as string;
      const variants = [segment, ...(aliasesByPath.get(prefix) ?? [])];
      const next: string[] = [];
      for (const base of keys) {
        for (const variant of variants) {
          next.push(base === "" ? variant : `${base}/${variant}`);
        }
      }
      keys = next;
    }
    for (const key of keys) {
      if (!index.has(key)) index.set(key, entry);
    }
  }
  return index;
}

/** True when `path` is a strict prefix of any indexed (canonical or alias) path. */
function isStrictPrefixOfKnownPath(
  path: string[],
  index: Map<string, RegistryEntry>,
): boolean {
  if (path.length === 0) return false;
  const prefix = path.join("/");
  for (const key of index.keys()) {
    if (key.length > prefix.length && key.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Diagnostic helpers                                                  */
/* ------------------------------------------------------------------ */

function registryIncompleteDiagnostic(
  ref: CommandReference,
  completeness: RegistryCompleteness,
  registry: CommandRegistry | undefined,
  message: string,
): Diagnostic {
  return {
    ruleId: "DCL-REGISTRY-INCOMPLETE",
    severity: "info",
    file: ref.file,
    line: ref.line,
    column: ref.column,
    endLine: ref.endLine,
    endColumn: ref.endColumn,
    reference: ref.raw,
    targetId: ref.targetId ?? registry?.targetId,
    registryVersion: registry?.version,
    registryCompleteness: completeness,
    registrySource:
      registry !== undefined ? registrySourceLabel(registry) : undefined,
    confidence: "unverifiable",
    message,
  };
}

/** Human-readable registry source list, e.g. `help-snapshot:fixtures/gemini-help.txt`. */
export function registrySourceLabel(
  registry: CommandRegistry,
): string | undefined {
  if (registry.sources.length === 0) return undefined;
  return registry.sources
    .map((s) => (s.path !== undefined ? `${s.kind}:${s.path}` : s.kind))
    .join(", ");
}

/** "complete" > "partial" > "unknown"; the weakest claim wins. */
function completenessRank(c: RegistryCompleteness): number {
  return c === "complete" ? 2 : c === "partial" ? 1 : 0;
}

function minCompleteness(
  a: RegistryCompleteness,
  b: RegistryCompleteness,
): RegistryCompleteness {
  return completenessRank(a) <= completenessRank(b) ? a : b;
}

function weakestCompleteness(
  values: readonly RegistryCompleteness[],
): RegistryCompleteness {
  if (values.length === 0) return "unknown";
  let weakest: RegistryCompleteness = "complete";
  for (const value of values) {
    weakest = minCompleteness(weakest, value);
  }
  return weakest;
}

function formatPath(path: string[]): string {
  return path.length === 0 ? "(root)" : path.join(" ");
}

/** Re-exported for callers that build diagnostics by hand. */
export type {
  DiagnosticConfidence,
  DiagnosticRuleId,
  DiagnosticSeverity,
};
