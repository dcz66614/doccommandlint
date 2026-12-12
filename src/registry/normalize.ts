/**
 * P043 DocCommandLint — registry normalizer (T005).
 *
 * Merges the per-source registry fragments produced by the help parser
 * (`help-parser.ts`), the explicit manifest (`manifest.ts`) and the
 * target adapters (T006/T007) into one `CommandRegistry` per target.
 *
 * Invariants (PROJECT_BOOK.md §5.3, IMPLEMENTATION_PLAN.md §4.2):
 *
 * - Options keep their `scopePath`. An option listed on a parent command
 *   never applies to a child command: a child only has the options its
 *   own entry lists with the child's `scopePath`. Every option inside
 *   one entry must therefore have `scopePath` equal to that entry's
 *   `path`; anything else is a bug in the producer and `normalizeRegistry`
 *   throws instead of silently re-pinning it.
 * - Completeness is per target and per command scope, never one global
 *   boolean hiding local gaps. A registry is only `complete` when the
 *   caller declares it complete AND every merged entry is `complete`.
 *   A fragment that is itself `partial` does not drag the registry down
 *   only when the gap it leaves open is proven closed by other
 *   fragments — and the proof is entry-level: the fragment's
 *   non-`complete` entries must all merge to `complete` (that is what
 *   per-subcommand snapshots are for: a root snapshot is `partial`
 *   because it lists subcommands without their options, and it stops
 *   being a gap once each subcommand has its own snapshot). A
 *   `partial` fragment whose entries are all `complete` leaves a
 *   *coverage* gap instead — entries that are missing entirely, such
 *   as OpenCode built-in commands or Gemini dynamic commands — and no
 *   merged entry can prove that gap closed, so the registry can be at
 *   most `partial` (FIX-T013-R01). The only exemption is a
 *   help-snapshot fragment, whose partial-ness is defined purely
 *   entry-wise by its producer (`help-parser.ts`); adapter and
 *   manifest fragments are never exempted, because their partial-ness
 *   may hide missing entries. What does drag the registry down is an
 *   entry that stays `partial`/`unknown`, a fragment that contributed
 *   no entries at all while claiming less than `complete` (its intended
 *   scope is unverifiable, so the registry can be at most `partial` —
 *   or its own completeness when there are no entries at all), or a
 *   non-empty `partial`/`unknown` fragment whose gap is not proven
 *   closed as above. Incomplete evidence always wins; a `complete`
 *   claim is only ever downgraded, never upgraded.
 * - Merging is additive knowledge, not a vote: entries for the same
 *   (kind, path) union their aliases and options. Completeness of a
 *   merged entry follows the contributors:
 *   - two `complete` contributors that disagree on options or aliases
 *     conflict -> the entry becomes `partial` (at least one of them is
 *     wrong; fail closed);
 *   - one `complete` contributor plus `partial`/`unknown` contributors
 *     that only add aliases stays `complete` (aliases are additive name
 *     knowledge — a subcommand snapshot legitimately does not repeat
 *     the aliases its parent help listing showed);
 *   - a `partial`/`unknown` contributor that adds an option the
 *     `complete` contributor did not list contradicts the complete
 *     claim -> the entry becomes `partial`;
 *   - no `complete` contributor -> the worst contributor wins.
 * - Slash scope coverage (`slashScopeCoverage`, FIX-R1 P1-R1-02) merges
 *   per scope: each scope takes the weakest claim among the fragments
 *   that declare it, and `knownBuiltinNames` union. A fragment that
 *   declares no coverage makes no claim about any scope and neither
 *   proves nor disproves it. The merged overall `completeness` is
 *   unaffected by scope coverage — a complete custom scope never
 *   upgrades the registry past `partial` while the built-in scope is
 *   uncovered (the FIX-T013-R01 gap rule still applies to the overall
 *   claim). A merged entry keeps its scope tag only when every scoped
 *   contributor agrees on it; a disagreement drops the tag (fail
 *   closed: the comparator then falls back to overall completeness).
 */

import type {
  CommandRegistry,
  RegistryCompleteness,
  RegistryEntry,
  RegistryOption,
  RegistrySource,
  SlashScopeCoverage,
} from "../core/types.js";

export interface NormalizeOptions {
  /**
   * Overall completeness the caller claims for the merged registry
   * (e.g. a manifest that declares itself complete, or an adapter that
   * verified full coverage). The normalizer only ever downgrades this
   * claim, never upgrades it: incomplete evidence always wins.
   */
  completeness: RegistryCompleteness;
  version?: string;
}

export interface NormalizeResult {
  registry: CommandRegistry;
  /** Notes about downgrades, conflicts and merged duplicates. */
  notes: string[];
}

/** "complete" > "partial" > "unknown" (higher = stronger claim). */
function completenessRank(c: RegistryCompleteness): number {
  return c === "complete" ? 2 : c === "partial" ? 1 : 0;
}

function minCompleteness(
  a: RegistryCompleteness,
  b: RegistryCompleteness,
): RegistryCompleteness {
  return completenessRank(a) <= completenessRank(b) ? a : b;
}

function entryKey(entry: RegistryEntry): string {
  return `${entry.kind}\0${entry.path.join("/")}`;
}

function optionKey(option: RegistryOption): string {
  return `${option.long ?? ""}\0${option.short ?? ""}\0${option.scopePath.join("/")}`;
}

function samePath(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((seg, i) => seg === b[i]);
}

function optionEquals(a: RegistryOption, b: RegistryOption): boolean {
  return (
    a.long === b.long &&
    a.short === b.short &&
    a.takesValue === b.takesValue &&
    samePath(a.scopePath, b.scopePath)
  );
}

/**
 * Check the invariants every producer must hold, without fixing anything:
 * entries belong to the registry's target, no duplicate (kind, path), and
 * every option's `scopePath` equals its entry's `path`. Returns error
 * messages (empty = valid). Shared by the manifest validator
 * (`manifest.ts`, user-facing input) and `normalizeRegistry` (internal
 * producer errors, which throw).
 */
export function checkEntryInvariants(
  targetId: string,
  entries: RegistryEntry[],
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const where = `${entry.kind} ${entry.path.join("/") || "(root)"}`;
    if (entry.targetId !== targetId) {
      errors.push(
        `entry ${where} has targetId ${JSON.stringify(entry.targetId)}, expected ${JSON.stringify(targetId)}`,
      );
    }
    const key = entryKey(entry);
    if (seen.has(key)) {
      errors.push(`duplicate registry entry: ${where}`);
    }
    seen.add(key);
    for (const option of entry.options) {
      if (!samePath(option.scopePath, entry.path)) {
        errors.push(
          `entry ${where} lists option ${option.long ?? option.short ?? "?"} with scopePath [${option.scopePath.join(", ")}], expected [${entry.path.join(", ")}]: options must not be flattened across subcommands`,
        );
      }
    }
  }
  return errors;
}

interface MergeState {
  entry: RegistryEntry;
  /** Whether any contributor claimed this entry complete. */
  completeContributors: number;
  /** Weakest completeness claim among all contributors. */
  weakestClaim: RegistryCompleteness;
  /** Option set of the (first) complete contributor, for conflict checks. */
  completeOptions: RegistryOption[] | null;
  completeAliases: string[] | null;
  conflicted: boolean;
}

function mergeEntries(entries: RegistryEntry[], notes: string[]): RegistryEntry[] {
  const byKey = new Map<string, MergeState>();

  for (const entry of entries) {
    const key = entryKey(entry);
    const state = byKey.get(key);
    if (state === undefined) {
      const merged: RegistryEntry = {
        targetId: entry.targetId,
        kind: entry.kind,
        path: [...entry.path],
        aliases: [...entry.aliases],
        options: entry.options.map((o) => ({ ...o, scopePath: [...o.scopePath] })),
        sourceKind: entry.sourceKind,
        completeness: entry.completeness,
      };
      if (entry.version !== undefined) merged.version = entry.version;
      if (entry.sourcePath !== undefined) merged.sourcePath = entry.sourcePath;
      if (entry.scope !== undefined) merged.scope = entry.scope;
      byKey.set(key, {
        entry: merged,
        completeContributors: entry.completeness === "complete" ? 1 : 0,
        weakestClaim: entry.completeness,
        completeOptions:
          entry.completeness === "complete" ? entry.options.map((o) => ({ ...o })) : null,
        completeAliases:
          entry.completeness === "complete" ? [...entry.aliases] : null,
        conflicted: false,
      });
      continue;
    }

    const merged = state.entry;
    const where = `${entry.kind} ${entry.path.join("/") || "(root)"}`;
    state.weakestClaim = minCompleteness(state.weakestClaim, entry.completeness);

    // Slash scope tag (FIX-R1 P1-R1-02): kept only when every scoped
    // contributor agrees; a disagreement drops the tag so the
    // comparator falls back to the registry's overall completeness.
    if (entry.scope !== undefined) {
      if (merged.scope === undefined) {
        merged.scope = entry.scope;
      } else if (merged.scope !== entry.scope) {
        notes.push(
          `conflicting slash scopes for ${where}; scope dropped`,
        );
        delete merged.scope;
      }
    }

    // Aliases: union, de-duplicated, order-preserving.
    for (const alias of entry.aliases) {
      if (!merged.aliases.includes(alias)) merged.aliases.push(alias);
    }
    // Options: union by identity; a takesValue disagreement keeps the
    // first-seen value and is recorded (it cannot be resolved here).
    for (const option of entry.options) {
      const existing = merged.options.find(
        (o) => optionKey(o) === optionKey(option),
      );
      if (existing === undefined) {
        merged.options.push({ ...option, scopePath: [...option.scopePath] });
      } else if (existing.takesValue !== option.takesValue) {
        notes.push(
          `option ${option.long ?? option.short ?? "?"} of ${where} disagrees on takesValue between sources; kept first-seen value`,
        );
      }
    }

    if (entry.completeness === "complete") {
      if (state.completeContributors >= 1) {
        // Two complete sources must agree, or at least one is wrong.
        const optionsAgree =
          state.completeOptions !== null &&
          entry.options.length === state.completeOptions.length &&
          entry.options.every((o) =>
            state.completeOptions!.some((c) => optionEquals(c, o)),
          );
        const aliasesAgree =
          state.completeAliases !== null &&
          entry.aliases.length === state.completeAliases.length &&
          entry.aliases.every((a) => state.completeAliases!.includes(a));
        if (!optionsAgree || !aliasesAgree) {
          state.conflicted = true;
          notes.push(
            `two complete sources disagree on ${where}; entry downgraded to partial`,
          );
        }
      }
      state.completeContributors += 1;
      if (state.completeOptions === null) {
        state.completeOptions = entry.options.map((o) => ({ ...o }));
      }
      if (state.completeAliases === null) {
        state.completeAliases = [...entry.aliases];
      }
    } else {
      // A partial/unknown contributor adding an option the complete
      // contributor did not list contradicts the complete claim.
      if (state.completeOptions !== null) {
        const newOption = entry.options.find(
          (o) => !state.completeOptions!.some((c) => optionEquals(c, o)),
        );
        if (newOption !== undefined) {
          state.conflicted = true;
          notes.push(
            `incomplete source lists option ${newOption.long ?? newOption.short ?? "?"} for ${where} that the complete source does not; entry downgraded to partial`,
          );
        }
      }
    }
  }

  return [...byKey.values()].map((state) => {
    if (state.conflicted) {
      // A conflict means at least one contributor is wrong: fail closed.
      state.entry.completeness = "partial";
    } else if (state.completeContributors >= 1) {
      // A complete contributor survives: weaker contributors only added
      // aliases (or nothing new) — see the conflict checks above.
      state.entry.completeness = "complete";
    } else {
      // No complete contributor: the weakest claim wins.
      state.entry.completeness = state.weakestClaim;
    }
    return state.entry;
  });
}

/**
 * Whether a non-empty, less-than-`complete` fragment's gap is proven
 * closed by the merged entries (FIX-T013-R01).
 *
 * Only help-snapshot fragments can prove closure this way: their
 * producer (`help-parser.ts`) defines partial-ness purely entry-wise —
 * a snapshot lists subcommands whose option sets are unknown, so each
 * such subcommand is a `partial` entry, and a dedicated snapshot for
 * that subcommand upgrades it to `complete`. The gap is therefore
 * closed exactly when the fragment has at least one non-`complete`
 * entry and every such entry merges to `complete`.
 *
 * Two carve-outs keep the proof honest:
 *
 * - A help fragment whose parse notes record a coverage-type problem
 *   is never closed by entry merging: an "unparseable command line"
 *   means a listed subcommand produced no entry at all, and "no
 *   Usage: line found" means the snapshot's scope itself is
 *   uncertain — in both cases the missing scope has no entry to
 *   close. Those notes are the fragment's gap description, carried in
 *   `sources[].detail` by `parsedHelpToRegistry`. An "unparseable
 *   option line" note is entry-level (it only affects that entry's
 *   options) and does not block closure.
 * - Every other producer (adapter, manifest) is never closed: its
 *   partial-ness may hide entries that were never emitted at all
 *   (OpenCode built-ins, Gemini dynamic commands), which no merged
 *   entry can account for. Downgrading is fail-closed — the registry
 *   stays `partial` and unmatched references stay UNVERIFIABLE.
 */
function fragmentGapClosedByMerge(
  fragment: CommandRegistry,
  merged: RegistryEntry[],
): boolean {
  // The fragment's producer is identified by its sources: only a
  // help-snapshot fragment (every source kind "help-snapshot") can
  // prove closure entry-wise. (Real producers record the same kind
  // on entries and sources; the sources are the fragment-level
  // provenance, so they decide here.)
  if (
    fragment.sources.length === 0 ||
    !fragment.sources.every((s) => s.kind === "help-snapshot")
  ) {
    return false;
  }
  const gapEntries = fragment.commands.filter(
    (e) => e.completeness !== "complete",
  );
  if (gapEntries.length === 0) return false;
  for (const source of fragment.sources) {
    const detail = source.detail ?? "";
    if (
      detail.includes("unparseable command line") ||
      detail.includes("no Usage: line found")
    ) {
      return false;
    }
  }
  const mergedByKey = new Map(merged.map((e) => [entryKey(e), e]));
  return gapEntries.every(
    (e) => mergedByKey.get(entryKey(e))?.completeness === "complete",
  );
}

/**
 * Merge per-scope slash coverage across fragments (FIX-R1 P1-R1-02;
 * FIX-R2 P1-R2-01 adds the version pin).
 *
 * Each scope takes the weakest claim among the fragments that declare
 * it; a fragment that declares no coverage makes no claim about any
 * scope. `knownBuiltinNames` union across declaring fragments. Returns
 * `undefined` when no fragment declares coverage — then the merged
 * registry carries none and the comparator falls back to overall
 * completeness, exactly as before this fix.
 *
 * The version pin (`builtinCoverage`) merges fail-closed: the merged
 * registry carries a pin only when every declaring fragment carries
 * the SAME pin (same pinned version, source, retrieval date, tag
 * commit and tarball SHA-256 — all five fields of the pin are
 * compared). When fragments disagree — or when a declaring fragment
 * carries no pin — the pin is dropped and a note is returned, so the
 * merged registry cannot claim a single version anchor its sources
 * do not agree on. The names union is unaffected: dropping the pin
 * never drops names. (FIX-R4 P3-R4-02: this comment previously said
 * three fields; the code has compared all five since FIX-R3.)
 */
function mergeSlashScopeCoverage(
  fragments: readonly CommandRegistry[],
): { coverage: SlashScopeCoverage | undefined; pinNote: string | null } {
  const declaring = fragments.filter(
    (f) => f.slashScopeCoverage !== undefined,
  );
  if (declaring.length === 0) return { coverage: undefined, pinNote: null };
  let custom: RegistryCompleteness = "complete";
  let builtin: RegistryCompleteness = "complete";
  const names = new Set<string>();
  let pin: SlashScopeCoverage["builtinCoverage"] | undefined;
  let pinAgrees = true;
  for (const fragment of declaring) {
    const coverage = fragment.slashScopeCoverage as SlashScopeCoverage;
    custom = minCompleteness(custom, coverage.custom);
    builtin = minCompleteness(builtin, coverage.builtin);
    for (const name of coverage.knownBuiltinNames ?? []) {
      names.add(name);
    }
    if (coverage.builtinCoverage === undefined) {
      pinAgrees = false;
    } else if (pin === undefined) {
      pin = coverage.builtinCoverage;
    } else if (
      pin.pinnedVersion !== coverage.builtinCoverage.pinnedVersion ||
      pin.source !== coverage.builtinCoverage.source ||
      pin.retrieved !== coverage.builtinCoverage.retrieved ||
      pin.tagCommit !== coverage.builtinCoverage.tagCommit ||
      pin.tarballSha256 !== coverage.builtinCoverage.tarballSha256
    ) {
      pinAgrees = false;
    }
  }
  const merged: SlashScopeCoverage = { custom, builtin };
  if (names.size > 0) merged.knownBuiltinNames = [...names].sort();
  let pinNote: string | null = null;
  if (pin !== undefined && pinAgrees) {
    merged.builtinCoverage = pin;
  } else if (pin !== undefined) {
    pinNote =
      "slash scope coverage pin dropped in merge: declaring fragments disagree on the builtin-coverage version anchor, so the merged registry makes no version claim";
  }
  return { coverage: merged, pinNote };
}

/**
 * Merge registry fragments for one target into a single registry.
 *
 * Throws on producer bugs (fragments for another target, duplicate
 * entries inside one fragment is left to merge, but option scope
 * violations). Completeness is only ever downgraded, never upgraded.
 */
export function normalizeRegistry(
  targetId: string,
  fragments: CommandRegistry[],
  options: NormalizeOptions,
): NormalizeResult {
  const notes: string[] = [];

  for (const fragment of fragments) {
    if (fragment.targetId !== targetId) {
      throw new Error(
        `cannot normalize registry for target ${JSON.stringify(targetId)}: fragment has targetId ${JSON.stringify(fragment.targetId)}`,
      );
    }
    const violations = checkEntryInvariants(targetId, fragment.commands);
    if (violations.length > 0) {
      throw new Error(
        `cannot normalize registry for target ${JSON.stringify(targetId)}: ${violations.join("; ")}`,
      );
    }
  }

  const allEntries = fragments.flatMap((f) => f.commands);
  // mergeEntries decides each merged entry's completeness from its
  // contributors (complete survives only without a conflict; otherwise
  // the weakest claim wins).
  const merged = mergeEntries(allEntries, notes);

  // Registry-level completeness: the declared claim, downgraded by the
  // merged entries. A non-complete entry means the registry cannot
  // claim complete, whatever the fragments claimed.
  let completeness = options.completeness;
  const incompleteEntry = merged.find((e) => e.completeness !== "complete");
  if (incompleteEntry !== undefined) {
    completeness = minCompleteness(completeness, "partial");
    notes.push(
      `registry completeness downgraded to ${completeness}: entry ${incompleteEntry.kind} ${incompleteEntry.path.join("/") || "(root)"} is ${incompleteEntry.completeness}`,
    );
  }
  // A fragment that contributed no entries while claiming less than
  // "complete" leaves an unverifiable gap: its intended scope is
  // unknown, so it can never be confirmed closed by other fragments.
  const emptyWeakFragments = fragments.filter(
    (f) => f.commands.length === 0 && f.completeness !== "complete",
  );
  if (emptyWeakFragments.length > 0) {
    if (merged.length === 0) {
      const worst = emptyWeakFragments
        .map((f) => f.completeness)
        .reduce(minCompleteness, "complete");
      completeness = minCompleteness(completeness, worst);
      notes.push(
        `registry completeness downgraded to ${completeness}: no fragment contributed any entries`,
      );
    } else {
      completeness = minCompleteness(completeness, "partial");
      notes.push(
        `registry completeness downgraded to ${completeness}: a ${emptyWeakFragments.map((f) => f.completeness).join("/")} source contributed no entries, so its scope is unverifiable`,
      );
    }
  }

  const sources: RegistrySource[] = [];
  const seenSources = new Set<string>();
  for (const fragment of fragments) {
    for (const source of fragment.sources) {
      const key = JSON.stringify(source);
      if (!seenSources.has(key)) {
        seenSources.add(key);
        sources.push({ ...source });
      }
    }
  }

  // A non-empty fragment that claims less than "complete" leaves a gap
  // that merging must prove closed, or the registry can be at most
  // "partial" (FIX-T013-R01; see `fragmentGapClosedByMerge`). Without
  // this, a partial adapter fragment whose entries are all complete —
  // OpenCode (built-ins it cannot enumerate) or Gemini (a dynamic
  // command that produced no entry) — would be silently absorbed by a
  // complete manifest and the merged registry misjudged "complete".
  for (const fragment of fragments) {
    if (fragment.completeness === "complete") continue;
    if (fragment.commands.length === 0) continue; // handled above
    if (fragmentGapClosedByMerge(fragment, merged)) continue;
    completeness = minCompleteness(completeness, "partial");
    notes.push(
      `registry completeness downgraded to ${completeness}: a ${fragment.completeness} source (${fragment.sources.map((s) => s.path !== undefined ? `${s.kind}:${s.path}` : s.kind).join(", ") || "unknown source"}) contributed entries but its coverage gap was not proven closed by any other source`,
    );
  }

  if (completeness === "complete" && merged.length === 0) {
    throw new Error(
      `cannot normalize a complete registry for target ${JSON.stringify(targetId)} with no commands: a complete registry must list at least one command`,
    );
  }
  if (completeness === "complete" && sources.length === 0) {
    throw new Error(
      `cannot normalize a complete registry for target ${JSON.stringify(targetId)} with no sources: a complete registry must record at least one source`,
    );
  }

  const registry: CommandRegistry = {
    schemaVersion: 1,
    targetId,
    completeness,
    commands: merged,
    sources,
  };
  // Per-scope slash coverage merges independently of the overall claim
  // (FIX-R1 P1-R1-02): a complete custom scope never upgrades the
  // overall completeness above, it only records what the custom scope
  // itself proves.
  const { coverage: slashScopeCoverage, pinNote } =
    mergeSlashScopeCoverage(fragments);
  if (slashScopeCoverage !== undefined) {
    registry.slashScopeCoverage = slashScopeCoverage;
  }
  if (pinNote !== null) notes.push(pinNote);
  const version =
    options.version ?? fragments.find((f) => f.version !== undefined)?.version;
  if (version !== undefined) registry.version = version;

  return { registry, notes };
}

/** An empty registry: nothing is known about the target. */
export function emptyRegistry(targetId: string): CommandRegistry {
  return {
    schemaVersion: 1,
    targetId,
    completeness: "unknown",
    commands: [],
    sources: [],
  };
}
