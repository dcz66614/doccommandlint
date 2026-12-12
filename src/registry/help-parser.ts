/**
 * P043 DocCommandLint — `--help` snapshot parser (T005).
 *
 * Parses the plain-text output of a CLI `--help` invocation (a snapshot
 * file supplied by the user — this module never runs a CLI itself) into a
 * command tree plus per-command options.
 *
 * Recognised layout (the common GNU/commander-style shape; section
 * headings are matched case-insensitively and must end with a colon):
 *
 * ```text
 * Usage: gemini config [options] [command]
 *
 * Options:
 *   -h, --help            display help for command
 *   --json                output as JSON
 *   --output <file>       write output to <file>
 *
 * Commands:
 *   list                  List configuration values
 *   get                   Get a configuration value
 * ```
 *
 * Completeness is fail-closed (PROJECT_BOOK.md §3.2, §5.3):
 *
 * - an empty snapshot, or one that is really an error message
 *   ("error: …", "unknown command", …), parses to `unknown`;
 * - a snapshot with no `Usage:` line, or with lines inside a recognised
 *   section that cannot be parsed as an option / command entry, parses
 *   to `partial` — the parse never claims `complete` on evidence it
 *   could not fully read;
 * - `complete` only means "this snapshot was fully parsed", i.e. the
 *   parse itself is trustworthy for the scope it covers. Whether the
 *   whole target registry is complete is the normalizer's decision
 *   (`normalize.ts`): a root snapshot alone never proves the
 *   subcommands' options.
 *
 * Options parsed here are pinned to the snapshot's own command scope
 * (`scopePath` = the snapshot's `commandPath`); subcommand options are
 * never inferred from a parent snapshot.
 */

import type {
  CommandRegistry,
  RegistryCompleteness,
  RegistryEntry,
  RegistryOption,
  RegistrySource,
} from "../core/types.js";

/** One option as parsed from a help snapshot (no scope yet). */
export interface ParsedHelpOption {
  /** Long option name without leading dashes, e.g. "help". */
  long?: string;
  /** Short option name without leading dash, e.g. "h". */
  short?: string;
  /** True when the option takes a value (`--output <file>`). */
  takesValue?: boolean;
}

/** One subcommand as listed in a help snapshot's Commands section. */
export interface ParsedHelpCommand {
  /** Subcommand name, e.g. "list". */
  name: string;
  /** Aliases shown in the listing, e.g. ["cfg"] for `config (cfg)`. */
  aliases: string[];
  /** Short description from the listing, when present. */
  description?: string;
}

/**
 * The result of parsing one `--help` snapshot.
 *
 * `commandPath` is the subcommand the snapshot belongs to (`[]` = root),
 * taken from the `Usage:` line when present, otherwise from the caller's
 * `commandPath` option, otherwise `[]`.
 */
export interface ParsedHelp {
  commandPath: string[];
  /** Executable token from the `Usage:` line, when one was found. */
  executable?: string;
  /** Raw `Usage:` line (without the "Usage:" prefix), when found. */
  usage?: string;
  /** Options of this command, scoped to `commandPath`. */
  options: ParsedHelpOption[];
  /** Subcommands listed by this snapshot. */
  commands: ParsedHelpCommand[];
  /** How completely this snapshot could be parsed (never over-claimed). */
  completeness: RegistryCompleteness;
  /** Human-readable reasons; non-empty unless `completeness` is "complete". */
  notes: string[];
}

export interface ParseHelpOptions {
  /**
   * Subcommand path the snapshot belongs to. Used when the snapshot has
   * no `Usage:` line to derive it from; the `Usage:` line wins when both
   * are present.
   */
  commandPath?: string[];
}

/** Section headings recognised in help text (case-insensitive). */
const OPTION_HEADINGS = ["options", "global options", "flags"];
const COMMAND_HEADINGS = ["commands", "available commands", "subcommands"];

const HEADING_PATTERN =
  /^\s*([A-Za-z][A-Za-z ]*?)\s*:\s*(.*?)\s*$/;
const USAGE_PATTERN = /^\s*usage\s*:\s*(.+?)\s*$/i;
/** First line of an error message rather than a help text. */
const ERROR_PATTERN =
  /^\s*(error|unknown command|command not found|invalid option)\b/i;

/**
 * Option line forms (description, if any, follows two or more spaces):
 * `--help`, `-h, --help`, `--output <file>`, `--output=<file>`,
 * `--output [file]`, `-o <file>`. A lone `--flag=value` counts as
 * taking a value; `--no-xyz` is a plain boolean flag named "no-xyz".
 */
const LONG_OPTION_PATTERN =
  /^(?:-([A-Za-z0-9]),\s*)?--([A-Za-z][\w-]*)(?:[ =](<[^>]*>|\[[^\]]*\]|[^ \t]+))?$/;
const SHORT_ONLY_PATTERN =
  /^-([A-Za-z0-9])(?:\s+(<[^>]*>|\[[^\]]*\]))?$/;

/**
 * Command listing line: `name`, `name (alias, alias)`, `name|alias`,
 * each optionally followed by a description separated by spaces.
 */
const COMMAND_LINE_PATTERN =
  /^([A-Za-z][\w-]*)(?:\s*\(([^)]*)\)|\|([A-Za-z][\w-]*))?(?:\s+.*)?$/;

/** Split "cfg, alias" / "cfg alias" alias lists. */
function splitAliases(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
}

function indentOf(line: string): number {
  const match = /^( *)/.exec(line);
  return match === null ? 0 : match[1].length;
}

function parseOptionLine(
  text: string,
): ParsedHelpOption | null {
  const longMatch = LONG_OPTION_PATTERN.exec(text);
  if (longMatch !== null) {
    const [, short, long, value] = longMatch;
    const option: ParsedHelpOption = { long };
    if (short !== undefined) option.short = short;
    if (value !== undefined) option.takesValue = true;
    return option;
  }
  const shortMatch = SHORT_ONLY_PATTERN.exec(text);
  if (shortMatch !== null) {
    const [, short, value] = shortMatch;
    const option: ParsedHelpOption = { short };
    if (value !== undefined) option.takesValue = true;
    return option;
  }
  return null;
}

/**
 * Parse the token before the first space-separated part of an option line
 * plus its value placeholder, ignoring the trailing description. The
 * description is separated from the flags by two or more spaces, so the
 * flag part is everything up to the first run of 2+ spaces.
 */
function optionHead(line: string): string {
  const trimmed = line.trim();
  const gap = /[ \t]{2,}/.exec(trimmed);
  return gap === null ? trimmed : trimmed.slice(0, gap.index);
}

function parseCommandLine(text: string): ParsedHelpCommand | null {
  const match = COMMAND_LINE_PATTERN.exec(text);
  if (match === null) return null;
  const [, name, parenAliases, pipeAlias] = match;
  const aliases: string[] = [];
  if (parenAliases !== undefined) aliases.push(...splitAliases(parenAliases));
  if (pipeAlias !== undefined) aliases.push(pipeAlias);
  // The description is whatever follows the name/aliases; keep it only
  // when it is not empty. Re-derive it from the raw line: strip the name
  // and alias parts, then trim.
  let rest = text.slice(name.length).trim();
  if (parenAliases !== undefined) {
    rest = rest.replace(/^\([^)]*\)/, "").trim();
  } else if (pipeAlias !== undefined) {
    rest = rest.replace(/^\|[A-Za-z][\w-]*/, "").trim();
  }
  const command: ParsedHelpCommand = { name, aliases };
  if (rest.length > 0) command.description = rest;
  return command;
}

/**
 * Derive the command path from a `Usage:` line body, e.g.
 * `gemini config [options] [command]` -> ["config"]. Bracketed and
 * angle-bracket placeholders (`[options]`, `<file>`) and dash-prefixed
 * tokens are skipped; the first bare token is the executable.
 */
function commandPathFromUsage(usageBody: string): {
  executable?: string;
  commandPath: string[];
} {
  const tokens = usageBody.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) return { commandPath: [] };
  const executable = tokens[0];
  const commandPath: string[] = [];
  for (const token of tokens.slice(1)) {
    if (token.startsWith("-")) continue;
    if (token.startsWith("[") || token.startsWith("<")) continue;
    // A bracketed group may start mid-token ("[options]"); only bare
    // words are command names.
    if (/^[A-Za-z][\w-]*$/.test(token)) commandPath.push(token);
  }
  return { executable, commandPath };
}

/**
 * Parse one `--help` text snapshot. Never throws on malformed input:
 * unparseable input yields `unknown`/`partial` with notes, never a
 * `complete` claim.
 */
export function parseHelpSnapshot(
  text: string,
  options: ParseHelpOptions = {},
): ParsedHelp {
  const notes: string[] = [];
  const lines = text.split(/\r\n|\r|\n/);

  const firstNonEmpty = lines.find((l) => l.trim().length > 0);
  if (firstNonEmpty === undefined) {
    return {
      commandPath: options.commandPath ?? [],
      options: [],
      commands: [],
      completeness: "unknown",
      notes: ["help snapshot is empty"],
    };
  }
  if (ERROR_PATTERN.test(firstNonEmpty)) {
    return {
      commandPath: options.commandPath ?? [],
      options: [],
      commands: [],
      completeness: "unknown",
      notes: [
        `help snapshot looks like an error message, not help text: ${firstNonEmpty.trim()}`,
      ],
    };
  }

  let usage: string | undefined;
  let executable: string | undefined;
  let commandPath = options.commandPath ?? [];
  let usageFound = false;
  for (const line of lines) {
    const match = USAGE_PATTERN.exec(line);
    if (match !== null) {
      usageFound = true;
      usage = match[1].trim();
      const derived = commandPathFromUsage(usage);
      if (derived.executable !== undefined) executable = derived.executable;
      // The Usage line is authoritative for the snapshot's scope.
      commandPath = derived.commandPath;
      break;
    }
  }
  if (!usageFound) {
    notes.push("no Usage: line found; cannot confirm which command this snapshot covers");
  }

  const parsedOptions: ParsedHelpOption[] = [];
  const parsedCommands: ParsedHelpCommand[] = [];
  let section: "options" | "commands" | null = null;
  let sawAnySection = false;
  // Indent of the first entry in the current section; deeper-indented
  // lines are wrapped descriptions, not new entries.
  let entryIndent = -1;

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    const trimmed = line.trim();
    const indent = indentOf(line);
    // Section headings sit at column 0; entries are indented. Requiring
    // indent 0 keeps a description colon (e.g. "list  List: all items")
    // from being mistaken for a heading.
    const heading = indent === 0 ? HEADING_PATTERN.exec(line) : null;
    if (heading !== null) {
      const name = heading[1].toLowerCase();
      if (OPTION_HEADINGS.includes(name)) {
        section = "options";
        sawAnySection = true;
        entryIndent = -1;
        return;
      }
      if (COMMAND_HEADINGS.includes(name)) {
        section = "commands";
        sawAnySection = true;
        entryIndent = -1;
        return;
      }
      // Any other "X:" heading ends the current section.
      section = null;
      return;
    }
    if (section === null || trimmed.length === 0) return;

    if (entryIndent >= 0 && indent > entryIndent) {
      // Wrapped description continuation of the previous entry.
      return;
    }
    if (section === "options") {
      if (!trimmed.startsWith("-")) {
        // A non-dash line at entry indent inside Options is a wrapped
        // description only when we already have an entry; otherwise it is
        // unparseable content.
        if (parsedOptions.length > 0) return;
        notes.push(
          `line ${lineNo}: unparseable option line: ${trimmed}`,
        );
        return;
      }
      const option = parseOptionLine(optionHead(line));
      if (option === null) {
        notes.push(`line ${lineNo}: unparseable option line: ${trimmed}`);
        return;
      }
      if (entryIndent < 0) entryIndent = indent;
      parsedOptions.push(option);
      return;
    }
    // section === "commands"
    const command = parseCommandLine(trimmed);
    if (command === null) {
      notes.push(`line ${lineNo}: unparseable command line: ${trimmed}`);
      return;
    }
    if (entryIndent < 0) entryIndent = indent;
    parsedCommands.push(command);
  });

  let completeness: RegistryCompleteness;
  if (!usageFound && !sawAnySection) {
    completeness = "unknown";
    notes.push("no recognizable help sections (Usage/Options/Commands) found");
  } else if (notes.length > 0) {
    completeness = "partial";
  } else {
    completeness = "complete";
  }

  const result: ParsedHelp = {
    commandPath,
    options: parsedOptions,
    commands: parsedCommands,
    completeness,
    notes,
  };
  if (executable !== undefined) result.executable = executable;
  if (usage !== undefined) result.usage = usage;
  return result;
}

/**
 * Convert a parsed help snapshot into a `CommandRegistry` fragment.
 *
 * - One entry for the snapshot's own command, carrying the parsed options
 *   (each pinned to `scopePath` = the snapshot's `commandPath`).
 * - One entry per listed subcommand, with no options: the parent snapshot
 *   proves the subcommand exists, but says nothing about its options, so
 *   such an entry is `partial` even when the parse itself is `complete`.
 *   A dedicated per-subcommand snapshot upgrades it (see `normalize.ts`).
 * - An `unknown` parse contributes no entries at all.
 */
export function parsedHelpToRegistry(
  parsed: ParsedHelp,
  targetId: string,
  opts: { version?: string; sourcePath?: string } = {},
): CommandRegistry {
  const source: RegistrySource = { kind: "help-snapshot" };
  if (opts.sourcePath !== undefined) source.path = opts.sourcePath;
  if (parsed.notes.length > 0) {
    source.detail = parsed.notes.join("; ");
  }

  const entries: RegistryEntry[] = [];
  if (parsed.completeness !== "unknown") {
    const rootEntry: RegistryEntry = {
      targetId,
      kind: "cli-command",
      path: [...parsed.commandPath],
      aliases: [],
      options: parsed.options.map((o) => {
        const option: RegistryOption = {
          scopePath: [...parsed.commandPath],
        };
        if (o.long !== undefined) option.long = o.long;
        if (o.short !== undefined) option.short = o.short;
        if (o.takesValue !== undefined) option.takesValue = o.takesValue;
        return option;
      }),
      sourceKind: "help-snapshot",
      completeness: parsed.completeness,
    };
    if (opts.version !== undefined) rootEntry.version = opts.version;
    if (opts.sourcePath !== undefined) rootEntry.sourcePath = opts.sourcePath;
    entries.push(rootEntry);

    for (const sub of parsed.commands) {
      const entry: RegistryEntry = {
        targetId,
        kind: "cli-command",
        path: [...parsed.commandPath, sub.name],
        aliases: [...sub.aliases],
        options: [],
        sourceKind: "help-snapshot",
        // Existence is known; the option set is not.
        completeness: parsed.completeness === "complete" ? "partial" : parsed.completeness,
      };
      if (opts.version !== undefined) entry.version = opts.version;
      if (opts.sourcePath !== undefined) entry.sourcePath = opts.sourcePath;
      entries.push(entry);
    }
  }

  // Registry-level completeness is the worst scope covered: a root
  // snapshot that lists subcommands proves those subcommands exist but
  // not their options, so the registry as a whole is only "partial"
  // until per-subcommand snapshots fill the gaps (see normalize.ts).
  const registryCompleteness: RegistryCompleteness =
    parsed.completeness === "complete" && parsed.commands.length === 0
      ? "complete"
      : parsed.completeness === "complete"
        ? "partial"
        : parsed.completeness;

  const registry: CommandRegistry = {
    schemaVersion: 1,
    targetId,
    completeness: registryCompleteness,
    commands: entries,
    sources: [source],
  };
  if (opts.version !== undefined) registry.version = opts.version;
  return registry;
}
