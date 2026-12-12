/**
 * P043 DocCommandLint — OpenCode adapter (T007).
 *
 * Statically reads a project's OpenCode custom slash commands and returns
 * them as a `CommandRegistry` fragment (PROJECT_BOOK.md §1.5, §3.3;
 * IMPLEMENTATION_PLAN.md §5 T007).
 *
 * Sources read (project scope only — never the global user config):
 *
 * - `<root>/.opencode/commands/<nested>.md` — the file name (plus any nested
 *   directories) is the command name: `team/review.md` becomes
 *   `/team/review`. Only `.md` files are discovered (upstream behaviour);
 *   the file *contents* are never read at all — the name comes from the
 *   path alone, so a `!` shell block inside a command file is only ever
 *   text to this adapter and is never executed, expanded or spawned.
 * - `<root>/.opencode/command/<nested>.md` — the legacy singular directory,
 *   also discovered upstream; lower priority than `commands/`.
 * - `<root>/opencode.json` / `<root>/opencode.jsonc` — the `commands`
 *   object, parsed with `jsonc-parser` (comments and trailing commas
 *   allowed). Each command requires a `template` string (upstream
 *   contract); anything else is skipped with a note, never guessed.
 *   The legacy singular `command` key is accepted only when `commands`
 *   is absent, with a note.
 *
 * Precedence within one project (lowest wins -> highest wins), following
 * the upstream rule "later sources replace earlier commands with the
 * same name; project sources take precedence over global sources":
 * legacy `command/` dir < `commands/` dir < `opencode.json` <
 * `opencode.jsonc`. A collision keeps exactly one entry (the winner's
 * `sourcePath`); the shadowed source is recorded in the registry's
 * `sources[].detail` and in the scan notes, so the override is
 * auditable instead of silent. The JSON-over-Markdown and
 * JSONC-over-JSON orderings inside one project are adapter decisions:
 * upstream only documents the "later replaces earlier" rule, so they
 * are flagged in the T007 handoff for review.
 *
 * Completeness is per command scope (PROJECT_BOOK.md §3.2, §5.3;
 * FIX-R1 P1-R1-02; FIX-R3 P1-R3-01, P1-R3-02):
 *
 * - The returned registry is ALWAYS `partial` overall. This adapter can
 *   only prove the project-level custom commands; OpenCode's built-in
 *   TUI commands cannot be recovered from the project tree, and MVP
 *   must not pretend otherwise. A path-less source entry records that
 *   caveat explicitly. Built-ins must be supplemented by a help
 *   snapshot or an explicit manifest (merged by `normalize.ts`).
 * - The custom scope is `"complete"` ONLY when every project
 *   custom-command source was enumerated without a coverage gap. A gap
 *   is any place the adapter could not prove what is there: a directory
 *   deeper than the depth cap, more command files than the file-count
 *   cap, a directory that cannot be read, a skipped symlink (top-level
 *   or nested), a config file that cannot be read, or a config file
 *   that cannot be parsed. Any gap downgrades the custom scope to
 *   `"partial"`, so a skipped real command yields only UNVERIFIABLE
 *   (never a deterministic UNKNOWN). The gap is recorded in the scan
 *   notes and in the affected source's detail.
 * - The known built-in names are version-aware (FIX-R3 P1-R3-01): the
 *   target's declared version selects the pinned list for that version
 *   (1.1.54, 1.19.1, 2.5.0); an undeclared or unpinned version uses the
 *   fail-closed union across all pinned versions and records NO pin.
 *   The registry therefore declares `slashScopeCoverage: { custom:
 *   <complete|partial>, builtin: "complete" }` when the target version
 *   is pinned (the pinned list is proven complete across TUI + server +
 *   app — FIX-R4 P1-R4-01), and `builtin: "partial"` when it is not.
 *   The comparator uses that to give a deleted project custom command
 *   a deterministic `DCL-SLASH-UNKNOWN` only when the builtin scope is
 *   proven complete (pinned target); on an unversioned/unpinned target
 *   an unmatched slash reference stays UNVERIFIABLE (FIX-R4 P1-R4-02).
 * - Each *entry* is `complete`: its name is fully determined by its
 *   filename or config key. Entry completeness is about the entry's own
 *   data; registry completeness is about coverage of the target.
 * - A malformed JSONC file contributes no entries, is recorded as a
 *   source with a parse-failure detail, and is a coverage gap (the
 *   custom scope becomes "partial"); the adapter never throws on
 *   malformed data (same precedent as `parseHelpSnapshot` in T005).
 *   A missing or non-directory `sourceRoot` is a caller error and
 *   throws.
 *
 * Safety (PROJECT_BOOK.md §10.1): this module only calls `stat`,
 * `lstat`, `realpath`, `readdir` and `readFile`. It never spawns a
 * process, never evaluates anything, and never reads anything outside
 * `sourceRoot` — in particular never `~/.config/opencode/`. A symlinked
 * file or directory inside `.opencode/commands/` is skipped (and is a
 * coverage gap); a symlinked top-level command directory or config file
 * is skipped as a coverage gap; and a symlinked intermediate directory
 * (`.opencode` itself) is followed only when its realpath stays inside
 * `sourceRoot` — the boundary is the project root, and `lstat` +
 * realpath enforce it, so a link can never pull names in from outside
 * the project.
 */

import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { parse as parseJsonc, type ParseError } from "jsonc-parser";
import type {
  CommandRegistry,
  RegistryCompleteness,
  RegistryEntry,
  RegistrySource,
} from "../../core/types.js";
import {
  OPENCODE_KNOWN_BUILTIN_NAMES,
  resolveOpenCodeBuiltinCoverage,
} from "./opencode-builtins.js";

/** Default target id when the caller does not supply one. */
export const OPENCODE_DEFAULT_TARGET_ID = "opencode";

/**
 * Known OpenCode built-in slash-command names for the default (v2.5.0)
 * pinned version — see ./opencode-builtins.ts for the full provenance,
 * the per-surface derivation, and the names the v2.5.0 re-derivation
 * dropped. Re-exported here so existing imports keep working. NOTE:
 * since FIX-R3 P1-R3-01 this default list is NOT what the adapter uses
 * for every target — `scanOpenCodeRegistry` resolves the list from the
 * target's declared version (pinned version's list, or the fail-closed
 * union for an undeclared/unpinned version). Use
 * `resolveOpenCodeBuiltinCoverage` for version-aware selection.
 */
export { OPENCODE_KNOWN_BUILTIN_NAMES };
export type { OpenCodeBuiltinCoveragePin } from "./opencode-builtins.js";

/** Project command directories, lowest precedence first. */
export const OPENCODE_COMMAND_DIRS = [
  ".opencode/command",
  ".opencode/commands",
] as const;

/** Project config files, lowest precedence first. */
export const OPENCODE_CONFIG_FILES = [
  "opencode.json",
  "opencode.jsonc",
] as const;

/** One command-name segment: `team`, `review`, `my-command`, `v2`. */
const NAME_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Recursion / file-count guards against pathological command trees. */
const MAX_COMMAND_DEPTH = 16;
const MAX_COMMAND_FILES = 2000;

/**
 * Classify a filesystem error into "the thing genuinely does not exist"
 * vs "the thing exists (or may exist) but cannot be read" (FIX-R3
 * P1-R3-02). Only a genuine ENOENT/ENOTDIR is treated as absent. A
 * permission error, a symlink loop, or any other failure is a coverage
 * gap: the adapter must never treat "cannot read" as "nothing there".
 */
export function classifyFsError(error: unknown): "not-found" | "unreadable" {
  const code =
    error instanceof Error && "code" in error
      ? (error as NodeJS.ErrnoException).code
      : undefined;
  return code === "ENOENT" || code === "ENOTDIR" ? "not-found" : "unreadable";
}

/** True when `resolved` is inside `rootRealpath` (or is the root itself). */
function isInsideRoot(resolved: string, rootRealpath: string): boolean {
  return resolved === rootRealpath || resolved.startsWith(rootRealpath + sep);
}

export interface OpenCodeAdapterOptions {
  /** Target id for the registry (defaults to `"opencode"`). */
  targetId?: string;
  /**
   * The target's upstream OpenCode version (FIX-R3 P1-R3-01), e.g.
   * "1.1.54" / "1.19.1" / "2.5.0" — normally `target.version` from the
   * config. It selects which pinned builtin list the adapter checks
   * against (an undeclared or unpinned version uses the fail-closed
   * union and records no pin) and is recorded on the registry and its
   * entries.
   */
  version?: string;
}

/** Detailed result of a scan: the registry plus human-readable notes. */
export interface OpenCodeScanResult {
  registry: CommandRegistry;
  /** Notes about skips, collisions, parse failures and limits hit. */
  notes: string[];
}

/** One discovered command before precedence merging. */
interface DiscoveredCommand {
  /** Slash segments without the leading "/", e.g. ["team", "review"]. */
  path: string[];
  /** Project-relative source path, e.g. ".opencode/commands/team/review.md". */
  sourcePath: string;
}

/**
 * Derive slash-command segments from a `.md` file path relative to a
 * commands directory, e.g. `team/review.md` -> `["team", "review"]`.
 * Returns `null` (with a reason) when the file cannot be a command:
 * not a `.md` file, or a segment that is not a valid command name.
 */
export function commandPathFromCommandFile(
  relativePath: string,
): { path: string[] } | { error: string } {
  if (!relativePath.endsWith(".md")) {
    return { error: `not a .md file: ${relativePath}` };
  }
  const withoutExt = relativePath.slice(0, -".md".length);
  const segments = withoutExt.split("/");
  if (segments.some((s) => s.length === 0)) {
    return { error: `empty path segment in command file: ${relativePath}` };
  }
  const bad = segments.find((s) => !NAME_SEGMENT_PATTERN.test(s));
  if (bad !== undefined) {
    return {
      error:
        `invalid command name segment ${JSON.stringify(bad)} in file: ${relativePath}`,
    };
  }
  return { path: segments };
}

/**
 * Parse the `commands` object of one OpenCode JSON/JSONC config file.
 *
 * `text` is parsed with `jsonc-parser` (comments and trailing commas
 * allowed); it is never executed. Returns the discovered commands plus
 * notes; never throws on malformed input — a value that is not an
 * object, a `commands` value that is not an object, or a command entry
 * without a string `template` is skipped with a note. `parseFailed` is
 * true when the file could not be read as a command table at all
 * (malformed JSONC, non-object top level, non-object `commands` table):
 * the caller treats that as a coverage gap (FIX-R3 P1-R3-02), because
 * commands the file may contain are unknown. Individual bad entries are
 * NOT parse failures — they are skipped by the upstream contract
 * (template required), so no command is hidden by them.
 */
export function parseOpenCodeCommandsConfig(
  text: string,
  sourcePath: string,
): {
  commands: DiscoveredCommand[];
  notes: string[];
  parseFailed: boolean;
} {
  const notes: string[] = [];
  const commands: DiscoveredCommand[] = [];

  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(text, errors, {
    allowTrailingComma: true,
  });
  if (errors.length > 0) {
    notes.push(
      `JSONC parse failed in ${sourcePath}: ${errors
        .map((e) => `offset ${e.offset} (code ${e.error})`)
        .join("; ")}; no commands read from this file`,
    );
    return { commands, notes, parseFailed: true };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    notes.push(
      `top-level value in ${sourcePath} is not a JSON object; no commands read from this file`,
    );
    return { commands, notes, parseFailed: true };
  }
  const config = parsed as Record<string, unknown>;

  // Current upstream key is `commands` (plural); the legacy singular
  // `command` key is honoured only when `commands` is absent.
  let table: unknown = config["commands"];
  if (table === undefined && config["command"] !== undefined) {
    table = config["command"];
    notes.push(
      `using legacy singular "command" key in ${sourcePath} ("commands" not present)`,
    );
  }
  if (table === undefined) {
    return { commands, notes, parseFailed: false };
  }
  if (
    table === null ||
    typeof table !== "object" ||
    Array.isArray(table)
  ) {
    notes.push(
      `"commands" in ${sourcePath} is not an object; no commands read from this file`,
    );
    return { commands, notes, parseFailed: true };
  }

  for (const [rawName, value] of Object.entries(
    table as Record<string, unknown>,
  )) {
    const name = rawName.startsWith("/") ? rawName.slice(1) : rawName;
    const segments = name.split("/");
    const bad = segments.find(
      (s) => s.length === 0 || !NAME_SEGMENT_PATTERN.test(s),
    );
    if (bad !== undefined) {
      notes.push(
        `invalid command name ${JSON.stringify(rawName)} in ${sourcePath}; skipped`,
      );
      continue;
    }
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value)
    ) {
      notes.push(
        `command ${JSON.stringify(rawName)} in ${sourcePath} is not an object with a "template"; skipped`,
      );
      continue;
    }
    const template = (value as Record<string, unknown>)["template"];
    if (typeof template !== "string" || template.trim().length === 0) {
      notes.push(
        `command ${JSON.stringify(rawName)} in ${sourcePath} has no string "template"; skipped`,
      );
      continue;
    }
    commands.push({ path: segments, sourcePath });
  }
  return { commands, notes, parseFailed: false };
}

/**
 * Structured result of scanning one commands directory: the commands
 * found plus whether the enumeration was provably complete (FIX-R3
 * P1-R3-02). Any place the scan could not prove what is there is a
 * coverage gap, recorded in `gaps` and in the scan notes.
 */
export interface CommandDirScanResult {
  commands: DiscoveredCommand[];
  coverageComplete: boolean;
  gaps: string[];
}

/**
 * Recursively collect `.md` command files under one commands directory.
 * Symlinks, hidden entries and non-`.md` files are skipped; unreadable
 * directories, the depth cap and the file-count cap are coverage gaps
 * (FIX-R3 P1-R3-02): a skipped symlink or an unreadable directory may
 * hide a real command, so the caller must downgrade the custom scope
 * to "partial" instead of claiming "complete". File *contents* are
 * never read.
 */
async function scanCommandDir(
  dirAbs: string,
  dirRel: string,
  notes: string[],
): Promise<CommandDirScanResult> {
  const found: DiscoveredCommand[] = [];
  const gaps: string[] = [];
  let fileCount = 0;

  async function walk(currentAbs: string, currentRel: string, depth: number): Promise<void> {
    if (depth > MAX_COMMAND_DEPTH) {
      const gap =
        `stopped descending into ${currentRel}: directory depth exceeds ${MAX_COMMAND_DEPTH}`;
      notes.push(gap);
      gaps.push(gap);
      return;
    }
    let entries;
    try {
      entries = await readdir(currentAbs, { withFileTypes: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const gap = `cannot read directory ${currentRel}: ${reason}`;
      notes.push(gap);
      gaps.push(gap);
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      // Never follow symlinks: a link must not pull names in from
      // outside the project — and because the link may hide a real
      // command, skipping one is a coverage gap (FIX-R3 P1-R3-02).
      if (entry.isSymbolicLink()) {
        const gap =
          `skipped symlink ${currentRel}/${entry.name}: symlinks are not followed, ` +
          `so commands behind it are unknown`;
        notes.push(gap);
        gaps.push(gap);
        continue;
      }
      const childAbs = join(currentAbs, entry.name);
      const childRel = `${currentRel}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(childAbs, childRel, depth + 1);
      } else if (entry.isFile()) {
        if (!entry.name.endsWith(".md")) continue;
        fileCount += 1;
        if (fileCount > MAX_COMMAND_FILES) {
          const gap =
            `stopped after ${MAX_COMMAND_FILES} command files in ${dirRel}: file limit reached, ` +
            `so further command files are unknown`;
          notes.push(gap);
          gaps.push(gap);
          return;
        }
        const relToDir = childRel.slice(dirRel.length + 1);
        const parsed = commandPathFromCommandFile(relToDir);
        if ("error" in parsed) {
          notes.push(`${parsed.error} (in ${dirRel})`);
          continue;
        }
        found.push({ path: parsed.path, sourcePath: childRel });
      }
    }
  }

  await walk(dirAbs, dirRel, 0);
  return { commands: found, coverageComplete: gaps.length === 0, gaps };
}

/**
 * Scan a project root for OpenCode custom slash commands and return the
 * detailed result (registry + notes). The registry is always `partial`
 * — see the module header for why built-ins are out of scope.
 */
export async function scanOpenCodeRegistry(
  sourceRoot: string,
  options: OpenCodeAdapterOptions = {},
): Promise<OpenCodeScanResult> {
  const targetId = options.targetId ?? OPENCODE_DEFAULT_TARGET_ID;
  const notes: string[] = [];
  const sources: RegistrySource[] = [];

  let rootStat;
  try {
    rootStat = await stat(sourceRoot);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `opencode adapter: source root ${JSON.stringify(sourceRoot)} cannot be read: ${reason}`,
      { cause: error },
    );
  }
  if (!rootStat.isDirectory()) {
    throw new Error(
      `opencode adapter: source root ${JSON.stringify(sourceRoot)} is not a directory`,
    );
  }

  // Merge in precedence order (lowest first); a later source replaces
  // an earlier command of the same name. `winner` keeps the winning
  // discovery; `shadowedBy` records every override for the sources list.
  const winner = new Map<string, DiscoveredCommand>();
  const shadowedBy = new Map<string, string[]>();

  function absorb(discovered: DiscoveredCommand[], origin: string): void {
    for (const cmd of discovered) {
      const key = cmd.path.join("/");
      const previous = winner.get(key);
      if (previous !== undefined && previous.sourcePath !== cmd.sourcePath) {
        const list = shadowedBy.get(key) ?? [];
        list.push(previous.sourcePath);
        shadowedBy.set(key, list);
        notes.push(
          `command /${key} from ${previous.sourcePath} is overridden by ${cmd.sourcePath} (${origin})`,
        );
      }
      winner.set(key, cmd);
    }
  }

  // Resolve the version-aware builtin coverage first (FIX-R3 P1-R3-01):
  // a pinned target version selects that version's list; an undeclared
  // or unpinned version uses the fail-closed union and records no pin.
  const resolvedBuiltin = resolveOpenCodeBuiltinCoverage(options.version);

  // The realpath of the root, for the inside-root boundary check
  // (FIX-R3 P2-R3-03). If realpath fails, fall back to the given root;
  // entries that cannot be resolved are recorded as gaps below.
  let rootRealpath = sourceRoot;
  try {
    rootRealpath = await realpath(sourceRoot);
  } catch {
    // Keep sourceRoot; per-entry checks decide.
  }

  // Every place the adapter could not prove what is there (FIX-R3
  // P1-R3-02). Any gap downgrades the custom scope to "partial".
  const coverageGaps: string[] = [];

  // 1. Markdown command directories (legacy singular first).
  for (const dirRel of OPENCODE_COMMAND_DIRS) {
    const dirAbs = join(sourceRoot, dirRel);
    // lstat, not stat: a symlink must be detected, not followed
    // (FIX-R3 P2-R3-03).
    let dirLstat;
    try {
      dirLstat = await lstat(dirAbs);
    } catch (error) {
      if (classifyFsError(error) === "not-found") {
        continue; // Directory simply absent: not an error.
      }
      const gap =
        `${dirRel} cannot be examined: ` +
        `${error instanceof Error ? error.message : String(error)}; ` +
        `its commands are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    if (dirLstat.isSymbolicLink()) {
      const gap =
        `${dirRel} is a symlink: symlinks are not followed, so ` +
        `commands behind it are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    if (!dirLstat.isDirectory()) {
      notes.push(`${dirRel} exists but is not a directory; skipped`);
      continue;
    }
    // realpath boundary: a symlinked intermediate directory (e.g.
    // `.opencode` itself) must not make the adapter read outside the
    // project (FIX-R3 P2-R3-03).
    let dirRealpath: string;
    try {
      dirRealpath = await realpath(dirAbs);
    } catch (error) {
      const gap =
        `${dirRel} cannot be resolved: ` +
        `${error instanceof Error ? error.message : String(error)}; ` +
        `its commands are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    if (!isInsideRoot(dirRealpath, rootRealpath)) {
      const gap =
        `${dirRel} resolves outside the project root (${dirRealpath}): ` +
        `not read, so its commands are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    const before = notes.length;
    const scanned = await scanCommandDir(dirAbs, dirRel, notes);
    coverageGaps.push(...scanned.gaps);
    absorb(scanned.commands, dirRel);
    const detailParts = [`${scanned.commands.length} custom command(s) discovered`];
    const dirNotes = notes.slice(before).filter((n) => n.length > 0);
    if (dirNotes.length > 0) detailParts.push(dirNotes.join("; "));
    const source: RegistrySource = { kind: "opencode-config", path: dirRel };
    source.detail = detailParts.join("; ");
    sources.push(source);
  }

  // 2. JSON / JSONC config files (lowest precedence first).
  for (const fileRel of OPENCODE_CONFIG_FILES) {
    const fileAbs = join(sourceRoot, fileRel);
    let fileLstat;
    try {
      fileLstat = await lstat(fileAbs);
    } catch (error) {
      if (classifyFsError(error) === "not-found") {
        continue; // Config file simply absent: not an error.
      }
      const gap =
        `${fileRel} cannot be examined: ` +
        `${error instanceof Error ? error.message : String(error)}; ` +
        `commands it may contain are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    if (fileLstat.isSymbolicLink()) {
      const gap =
        `${fileRel} is a symlink: symlinks are not followed, so ` +
        `commands behind it are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    if (!fileLstat.isFile()) {
      notes.push(`${fileRel} exists but is not a regular file; skipped`);
      continue;
    }
    let fileRealpath: string;
    try {
      fileRealpath = await realpath(fileAbs);
    } catch (error) {
      const gap =
        `${fileRel} cannot be resolved: ` +
        `${error instanceof Error ? error.message : String(error)}; ` +
        `commands it may contain are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    if (!isInsideRoot(fileRealpath, rootRealpath)) {
      const gap =
        `${fileRel} resolves outside the project root (${fileRealpath}): ` +
        `not read, so commands it may contain are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    let text: string;
    try {
      text = await readFile(fileAbs, "utf8");
    } catch (error) {
      if (classifyFsError(error) === "not-found") {
        continue; // Removed between lstat and read: treat as absent.
      }
      const gap =
        `${fileRel} cannot be read: ` +
        `${error instanceof Error ? error.message : String(error)}; ` +
        `commands it may contain are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
      continue;
    }
    const before = notes.length;
    const parsed = parseOpenCodeCommandsConfig(text, fileRel);
    notes.push(...parsed.notes);
    if (parsed.parseFailed) {
      const gap =
        `${fileRel} could not be parsed as a command table; commands ` +
        `it may contain are unknown`;
      notes.push(gap);
      coverageGaps.push(gap);
    }
    absorb(parsed.commands, fileRel);
    const detailParts = [
      `${parsed.commands.length} custom command(s) discovered`,
    ];
    const fileNotes = notes.slice(before).filter((n) => n.length > 0);
    if (fileNotes.length > 0) detailParts.push(fileNotes.join("; "));
    const source: RegistrySource = { kind: "opencode-config", path: fileRel };
    source.detail = detailParts.join("; ");
    sources.push(source);
  }

  // The custom scope is complete only when every project source was
  // enumerated without a coverage gap (FIX-R3 P1-R3-02).
  const customCoverage: RegistryCompleteness =
    coverageGaps.length === 0 ? "complete" : "partial";

  // 3. Overrides, recorded on the shadowed sources so the audit trail
  // survives even when only the registry (not `notes`) is kept.
  for (const [key, losers] of shadowedBy) {
    const winning = winner.get(key);
    for (const loser of losers) {
      // A shadowed .md command's source is its directory entry
      // (path ".opencode/commands"); a shadowed config command's
      // source is the config file entry (path == the file).
      const source = sources.find(
        (s) =>
          s.path !== undefined &&
          (loser === s.path || loser.startsWith(`${s.path}/`)),
      );
      const text =
        `command /${key} from here is overridden by ` +
        `${winning?.sourcePath ?? "(unknown)"}`;
      if (source !== undefined) {
        source.detail = source.detail === undefined
          ? text
          : `${source.detail}; ${text}`;
      }
    }
  }

  if (sources.length === 0) {
    if (coverageGaps.length === 0) {
      sources.push({
        kind: "opencode-config",
        detail:
          "no .opencode/commands directory and no opencode.json/jsonc found; no project custom commands discovered",
      });
    } else {
      // Sources exist but none could be enumerated: say so, and say
      // why — never claim "no commands discovered" when the scan was
      // blocked (FIX-R3 P1-R3-02).
      sources.push({
        kind: "opencode-config",
        detail:
          `project custom-command sources could not be enumerated: ${coverageGaps.join("; ")}`,
      });
    }
  }

  // 4. The built-in caveat: this adapter never claims `complete` overall,
  // and the built-in scope is complete ONLY for a pinned target version.
  // FIX-R3 P1-R3-01: the known-built-in names are version-aware — the
  // target's declared version selects the pinned list for that version,
  // and an undeclared/unpinned version uses the fail-closed union and
  // records no pin (see ./opencode-builtins.ts). FIX-R4 P1-R4-01/02:
  // each pinned list is now proven complete across TUI + server + app,
  // so a pinned target's built-in scope is "complete" and a name in no
  // list of that version can be a built-in of that version; an
  // unversioned/unpinned target's built-in scope stays "partial" and
  // its unmatched slash references are UNVERIFIABLE, never UNKNOWN.
  sources.push({
    kind: "opencode-config",
    detail:
      (resolvedBuiltin.builtinComplete
        ? "Built-in OpenCode commands are covered by the pinned version's " +
          "list (proven complete across TUI, server and app surfaces); " +
          "supplement with a help snapshot or an explicit manifest to " +
          "cover other versions. Registry is partial by design; the " +
          `project custom-command scope is ${customCoverage} ` +
          "(see slashScopeCoverage)"
        : "Built-in OpenCode commands are not covered by this adapter " +
          "(they cannot be recovered from the project tree); supplement " +
          "with a help snapshot or an explicit manifest. Registry is " +
          `partial by design; the project custom-command scope is ${customCoverage} ` +
          "(see slashScopeCoverage)") +
      (coverageGaps.length > 0
        ? `; coverage gaps: ${coverageGaps.join("; ")}`
        : "") +
      `. ${resolvedBuiltin.versionNote}.`,
  });

  const entries: RegistryEntry[] = [...winner.values()]
    .sort((a, b) => {
      const ka = a.path.join("/");
      const kb = b.path.join("/");
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    })
    .map((cmd) => {
      const entry: RegistryEntry = {
        targetId,
        kind: "slash-command",
        path: [...cmd.path],
        aliases: [],
        options: [],
        sourceKind: "opencode-config",
        completeness: "complete",
        sourcePath: cmd.sourcePath,
        // Every entry this adapter emits is a project custom command.
        scope: "custom",
      };
      if (options.version !== undefined) entry.version = options.version;
      return entry;
    });

  const registry: CommandRegistry = {
    schemaVersion: 1,
    targetId,
    // Always partial: custom commands only; built-ins are uncovered.
    completeness: "partial",
    commands: entries,
    sources,
    // Per-scope coverage (FIX-R1 P1-R1-02; pin added FIX-R2 P1-R2-01;
    // version-aware selection + coverage gaps added FIX-R3 P1-R3-01/02;
    // builtin "complete" for pinned targets added FIX-R4 P1-R4-01/02):
    // the custom scope is complete only when every project source was
    // enumerated without a coverage gap; the built-in scope is complete
    // only when the target version is pinned (its list is proven
    // complete across TUI + server + app); otherwise the known-built-in
    // names are the fail-closed union and the built-in scope is
    // "partial" (no pin recorded then).
    slashScopeCoverage: {
      custom: customCoverage,
      builtin: resolvedBuiltin.builtinComplete ? "complete" : "partial",
      knownBuiltinNames: [...resolvedBuiltin.knownBuiltinNames],
      ...(resolvedBuiltin.builtinCoverage !== undefined
        ? { builtinCoverage: { ...resolvedBuiltin.builtinCoverage } }
        : {}),
    },
  };
  if (options.version !== undefined) registry.version = options.version;

  return { registry, notes };
}

/**
 * Scan a project root and return just the `CommandRegistry` fragment.
 * Notes are embedded in `registry.sources[].detail`; use
 * `scanOpenCodeRegistry` when the full note list is needed.
 */
export async function loadOpenCodeRegistry(
  sourceRoot: string,
  options: OpenCodeAdapterOptions = {},
): Promise<CommandRegistry> {
  const { registry } = await scanOpenCodeRegistry(sourceRoot, options);
  return registry;
}
