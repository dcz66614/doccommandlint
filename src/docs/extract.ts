/**
 * P043 DocCommandLint — command reference extraction (T004).
 *
 * Turns a T003 {@link ParsedDocument} into `CommandReference[]` plus the
 * lines that could not be safely restored (`unverifiable`).
 *
 * Sources (PROJECT_BOOK.md §5.2):
 *
 * - fenced code blocks whose language is in {@link SUPPORTED_FENCE_LANGUAGES}
 *   (`bash`, `sh`, `zsh`, `shell`, `console`, plus simple PowerShell
 *   `powershell` / `pwsh` / `ps1` per PROJECT_BOOK.md §3.1);
 * - inline code spans that explicitly contain a target executable or a
 *   slash command.
 *
 * Everything else is ignored by design: prose paragraphs are not AST
 * nodes the extractor reads, links and headings are not commands, and
 * fenced blocks in other languages (e.g. `python`, `json`) are skipped.
 * MDX JSX elements and `{…}` expressions are only ever read as text —
 * never evaluated — and inline code inside them is still picked up
 * because T003 flattens it into the node list (PROJECT_BOOK.md §10.1).
 *
 * Safety boundary (PROJECT_BOOK.md §10.1): this module only reads
 * strings. It never executes, spawns, or evaluates anything — no
 * `eval`, no `exec`, no `child_process`. OpenCode `!` shell blocks and
 * MDX components are parsed as text only; the `!` marker is stripped
 * before tokenizing.
 *
 * UNVERIFIABLE note: the frozen `CommandReference` type (T002,
 * `src/core/types.ts`) has no `confidence` field, and frozen types must
 * not be modified. Complex shell that cannot be safely restored is
 * therefore reported separately in {@link ExtractionResult.unverifiable}
 * (file/line/column/raw/reason), so T008 can turn it into a
 * `DCL-PARSE-UNSUPPORTED` / `unverifiable` diagnostic instead of a
 * deterministic "unknown command" error. Nothing here guesses at
 * parameters for such lines.
 */

import {
  parseDocument,
  parseDocumentFile,
  type CodeNode,
  type InlineCodeNode,
  type ParsedDocument,
} from "./markdown.js";
import {
  COMPOUND_COMMAND_KEYWORDS,
  stripLeadingAssignments,
  tokenizeShellLine,
  type ShellToken,
  type UnverifiableReason,
} from "../shell/tokenize.js";
import type {
  CommandReference,
  CommandReferenceOption,
  TargetConfig,
} from "../core/types.js";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

/** Fenced-code languages whose blocks are scanned for commands. */
export const SUPPORTED_FENCE_LANGUAGES: readonly string[] = [
  "bash",
  "sh",
  "zsh",
  "shell",
  "console",
  "powershell",
  "pwsh",
  "ps1",
];

/** Why one extracted line could not be safely restored. */
export type ExtractionUnsupportedReason = UnverifiableReason;

/** One line that could not be safely restored — never guessed at. */
export interface ExtractionUnsupported {
  /** File the line came from (as passed to the parser). */
  file: string;
  /** 1-based line of the line. */
  line: number;
  /** 1-based column of the first non-blank character of the command. */
  column: number;
  /** 1-based end line (same as `line`: unsupported lines are single-line). */
  endLine: number;
  /** 1-based end column (exclusive). */
  endColumn: number;
  /** Exact source text of the line (prompt stripped, as written). */
  raw: string;
  /** Where the line came from. */
  source: "code" | "inlineCode";
  /** Machine-readable cause. */
  reason: ExtractionUnsupportedReason;
  /** Short human-readable explanation. */
  message: string;
}

/** The result of extracting one document. */
export interface ExtractionResult {
  /** Command references with source positions. */
  references: CommandReference[];
  /** Lines that could not be safely restored (UNVERIFIABLE, not errors). */
  unverifiable: ExtractionUnsupported[];
}

/* ------------------------------------------------------------------ */
/* Target index                                                        */
/* ------------------------------------------------------------------ */

interface TargetIndex {
  /** executable / alias (exact) → target id. */
  byExecutable: ReadonlyMap<string, string>;
}

/** Build the executable → target lookup from the configured targets. */
function buildTargetIndex(targets: readonly TargetConfig[]): TargetIndex {
  const byExecutable = new Map<string, string>();
  for (const target of targets) {
    if (!byExecutable.has(target.executable)) {
      byExecutable.set(target.executable, target.id);
    }
    for (const alias of target.aliases ?? []) {
      if (!byExecutable.has(alias)) {
        byExecutable.set(alias, target.id);
      }
    }
  }
  return { byExecutable };
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

/**
 * Extract command references from an already-parsed document.
 *
 * Only supported fenced code blocks and inline code spans are read.
 * `targets` decides which executables count as "the target CLI": a
 * first token that is not a configured executable (or alias) is skipped
 * silently, as are filesystem paths, prose, and non-target CLIs.
 */
export function extractReferences(
  doc: ParsedDocument,
  targets: readonly TargetConfig[],
): ExtractionResult {
  const index = buildTargetIndex(targets);
  const result: ExtractionResult = { references: [], unverifiable: [] };
  for (const node of doc.nodes) {
    if (node.kind === "code") {
      extractFromCodeNode(node, doc.file, index, result);
    } else if (node.kind === "inlineCode") {
      extractFromInlineCodeNode(node, doc.file, index, result);
    }
  }
  return result;
}

/**
 * Parse a document from source text and extract its command references.
 * Convenience wrapper over `parseDocument` + {@link extractReferences}.
 */
export function extractDocument(
  source: string,
  file: string,
  targets: readonly TargetConfig[],
): ExtractionResult {
  return extractReferences(parseDocument(source, file), targets);
}

/**
 * Read a `.md` / `.mdx` file from disk (UTF-8) and extract its command
 * references. Throws on I/O errors and unsupported extensions; never on
 * document content.
 */
export async function extractDocumentFile(
  filePath: string,
  targets: readonly TargetConfig[],
): Promise<ExtractionResult> {
  const doc = await parseDocumentFile(filePath);
  return extractReferences(doc, targets);
}

/** True when the fence language is one whose blocks are scanned. */
export function isSupportedFenceLanguage(lang: string | null): boolean {
  if (lang === null) return false;
  const first = lang.trim().toLowerCase().split(/\s+/)[0] ?? "";
  return (SUPPORTED_FENCE_LANGUAGES as readonly string[]).includes(first);
}

/* ------------------------------------------------------------------ */
/* Fenced code blocks                                                  */
/* ------------------------------------------------------------------ */

function extractFromCodeNode(
  node: CodeNode,
  file: string,
  index: TargetIndex,
  result: ExtractionResult,
): void {
  if (!isSupportedFenceLanguage(node.lang)) return;
  const lines = node.value.split("\n");
  // The fence line itself is `node.start.line`; content starts one line
  // below it. A trailing empty line is the text before the closing fence.
  let heredocDelimiter: string | null = null;
  for (let k = 0; k < lines.length; k += 1) {
    const lineNo = node.start.line + 1 + k;
    const lineText = lines[k] as string;

    if (heredocDelimiter !== null) {
      // Inside a heredoc body: data, not commands — until the delimiter.
      if (lineText.trim() === heredocDelimiter) {
        heredocDelimiter = null;
      }
      continue;
    }

    const heredoc = findHeredoc(lineText);
    if (heredoc !== null) {
      // Tokenize the command part before `<<`; the heredoc itself is
      // multi-line input and cannot be restored from this line.
      const before = lineText.slice(0, heredoc.index);
      if (before.trim() !== "") {
        processLine(before, lineNo, 0, file, "code", index, result);
      }
      const prompt = stripPrompt(lineText);
      result.unverifiable.push({
        file,
        line: lineNo,
        column: prompt.stripped + 1,
        endLine: lineNo,
        endColumn: prompt.stripped + 1 + prompt.text.length,
        raw: prompt.text,
        source: "code",
        reason: "heredoc",
        message:
          "Heredoc input spans multiple lines and cannot be restored from one line.",
      });
      heredocDelimiter = heredoc.delimiter;
      continue;
    }

    processLine(lineText, lineNo, 0, file, "code", index, result);
  }
}

/* ------------------------------------------------------------------ */
/* Inline code spans                                                   */
/* ------------------------------------------------------------------ */

function extractFromInlineCodeNode(
  node: InlineCodeNode,
  file: string,
  index: TargetIndex,
  result: ExtractionResult,
): void {
  const valueLines = node.value.split("\n");
  for (let k = 0; k < valueLines.length; k += 1) {
    const lineText = valueLines[k] as string;
    // First line starts after the opening backticks; later lines start
    // at the beginning of their document line.
    const colBase =
      k === 0 ? inlineCodeContentColumn(node) - 1 : 0;
    processLine(
      lineText,
      node.start.line + k,
      colBase,
      file,
      "inlineCode",
      index,
      result,
    );
  }
}

/**
 * 1-based column where the inline-code content starts: the node's
 * opening backticks plus any leading whitespace inside the span.
 */
function inlineCodeContentColumn(node: InlineCodeNode): number {
  const raw = node.raw ?? "";
  const backticks = /^`+/.exec(raw);
  const fence = backticks !== null ? backticks[0].length : 1;
  const leading = /^[ \t]*/.exec(node.value)?.[0].length ?? 0;
  return node.start.column + fence + leading;
}

/* ------------------------------------------------------------------ */
/* One line                                                            */
/* ------------------------------------------------------------------ */

/**
 * Process one line of command text (one fenced-block line, or one line
 * of an inline code span).
 *
 * `colBase` is the 0-based column offset of `lineText` inside its
 * document line (0 for fenced lines; the backtick offset for the first
 * line of an inline code span).
 */
function processLine(
  lineText: string,
  lineNo: number,
  colBase: number,
  file: string,
  source: "code" | "inlineCode",
  index: TargetIndex,
  result: ExtractionResult,
): void {
  const prompt = stripPrompt(lineText);
  let text = prompt.text;
  // OpenCode `!` shell-block marker: text only, never executed.
  let bangStripped = 0;
  if (text.startsWith("!")) {
    const after = text.slice(1).replace(/^[ \t]+/, "");
    bangStripped = text.length - after.length;
    text = after;
  }
  if (text.trim() === "") return;
  if (text.trimStart().startsWith("#")) return; // Shell comment line.

  const tokenized = tokenizeShellLine(text);
  if (!tokenized.ok) {
    pushUnverifiable(
      file,
      lineNo,
      colBase + prompt.stripped + bangStripped,
      text,
      source,
      tokenized.reason,
      tokenized.message,
      result,
    );
    return;
  }

  // A line that opens with a compound construct (`if …; then …; fi`)
  // is one unverifiable construct, not one record per `;` segment.
  const firstSegment = tokenized.segments[0] as ShellToken[] | undefined;
  const firstCommand = firstSegment !== undefined
    ? stripLeadingAssignments(firstSegment)[0]
    : undefined;
  if (
    firstCommand !== undefined &&
    firstCommand.quoted === "none" &&
    (COMPOUND_COMMAND_KEYWORDS as readonly string[]).includes(
      firstCommand.value,
    )
  ) {
    pushUnverifiable(
      file,
      lineNo,
      colBase + prompt.stripped + bangStripped,
      text,
      source,
      "compound-command",
      "Compound shell construct cannot be restored from one line.",
      result,
    );
    return;
  }

  for (const segment of tokenized.segments) {
    extractFromSegment(
      segment,
      text,
      lineNo,
      colBase + prompt.stripped + bangStripped,
      file,
      source,
      index,
      result,
    );
  }
}
function pushUnverifiable(
  file: string,
  lineNo: number,
  colBase: number,
  text: string,
  source: "code" | "inlineCode",
  reason: ExtractionUnsupportedReason,
  message: string,
  result: ExtractionResult,
): void {
  const firstNonBlank = text.search(/[^ \t]/);
  const column = colBase + (firstNonBlank === -1 ? 0 : firstNonBlank) + 1;
  result.unverifiable.push({
    file,
    line: lineNo,
    column,
    endLine: lineNo,
    endColumn: column + text.trim().length,
    raw: text.trim(),
    source,
    reason,
    message,
  });
}

/* ------------------------------------------------------------------ */
/* One chain segment                                                   */
/* ------------------------------------------------------------------ */

/** Filesystem roots: a leading `/<root>/…` token is a path, not a slash command. */
const FILESYSTEM_ROOTS: ReadonlySet<string> = new Set([
  "usr",
  "bin",
  "sbin",
  "home",
  "etc",
  "opt",
  "var",
  "tmp",
  "root",
  "dev",
  "proc",
  "sys",
  "boot",
  "lib",
  "lib64",
  "mnt",
  "media",
  "srv",
  "private",
  "System",
  "Library",
  "Users",
  "Applications",
  "Windows",
]);

/** `/name` or `/a/b` — a slash command token (no `.`, no empty segment). */
const SLASH_TOKEN_RE = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

function extractFromSegment(
  segment: readonly ShellToken[],
  lineText: string,
  lineNo: number,
  colBase: number,
  file: string,
  source: "code" | "inlineCode",
  index: TargetIndex,
  result: ExtractionResult,
): void {
  const tokens = stripLeadingAssignments(segment);
  if (tokens.length === 0) return;
  const first = tokens[0] as ShellToken;

  // Compound commands (`if`, `for`, `(`, …) are not simple commands.
  if (
    first.quoted === "none" &&
    (COMPOUND_COMMAND_KEYWORDS as readonly string[]).includes(first.value)
  ) {
    pushUnverifiable(
      file,
      lineNo,
      colBase,
      lineText.slice(first.start, (tokens[tokens.length - 1] as ShellToken).end),
      source,
      "compound-command",
      "Compound shell construct cannot be restored from one line.",
      result,
    );
    return;
  }

  const raw = lineText.slice(
    first.start,
    (tokens[tokens.length - 1] as ShellToken).end,
  );
  const column = colBase + first.start + 1;
  const endColumn = colBase + (tokens[tokens.length - 1] as ShellToken).end + 1;

  // A leading `/…` token: slash command or filesystem path — never both.
  if (first.value.startsWith("/")) {
    extractFromSlashToken(tokens, raw, lineNo, column, endColumn, file, result);
    return;
  }

  // A token containing `/` anywhere else is a path invocation
  // (`./run.sh`, `scripts/build.sh`): explicitly not a command reference.
  if (first.value.includes("/")) return;

  // Non-target executables (`git`, `npm`, `rm`, …) are skipped silently.
  const targetId = index.byExecutable.get(first.value);
  if (targetId === undefined) return;

  const { commandPath, options } = splitPathAndOptions(tokens.slice(1));
  result.references.push({
    file,
    line: lineNo,
    column,
    endLine: lineNo,
    endColumn,
    raw,
    kind: "cli",
    executable: first.value,
    commandPath,
    options,
    targetId,
  });
}

function extractFromSlashToken(
  tokens: readonly ShellToken[],
  raw: string,
  lineNo: number,
  column: number,
  endColumn: number,
  file: string,
  result: ExtractionResult,
): void {
  const first = tokens[0] as ShellToken;
  // A dotted token (`/docs/guide.md`, `/usr/bin/x`) is a path, not a
  // slash command. A leading filesystem root (`/usr`, `/usr/…`,
  // `/home/…`) is a path too — the guard applies to single-segment
  // tokens as well as multi-segment ones (FIX-T013-R03). Anything
  // else matching `/name[/name…]` is a slash command.
  if (first.value.includes(".")) return;
  if (!SLASH_TOKEN_RE.test(first.value)) return;
  const firstSegment = first.value.split("/")[1] as string;
  if (FILESYSTEM_ROOTS.has(firstSegment)) {
    return;
  }
  const commandPath = first.value.slice(1).split("/");
  // Space-separated words after the slash token are further path
  // segments (e.g. `/mcp list` → ["mcp", "list"]), mirroring CLI
  // subcommands; bare words after the first option are arguments.
  // Tokens after the slash command are free-text arguments, never
  // options: slash commands take no `--option` model, so `--x` here
  // is recorded as nothing at all (FIX-T013-R02) — the path part is
  // still the leading bare words before the first option-like token.
  const { commandPath: extraPath } = splitPathAndOptions(
    tokens.slice(1),
  );
  result.references.push({
    file,
    line: lineNo,
    column,
    endLine: lineNo,
    endColumn,
    raw,
    kind: "slash",
    commandPath: [...commandPath, ...extraPath],
    options: [],
  });
}

/**
 * Split the tokens after the executable / slash token into the
 * subcommand path (leading bare words) and the options (`-x`,
 * `--long`, `--long=value`). Once an option appears, later bare words
 * are positional arguments, not subcommands — and `--` ends option
 * parsing entirely. An option value after `=` is recorded; a following
 * bare token is never consumed as a value, because the extractor has
 * no registry to say whether the option takes one.
 */
function splitPathAndOptions(
  rest: readonly ShellToken[],
): { commandPath: string[]; options: CommandReferenceOption[] } {
  const commandPath: string[] = [];
  const options: CommandReferenceOption[] = [];
  let seenOption = false;
  let endOfOptions = false;
  for (const token of rest) {
    if (!endOfOptions && token.value === "--" && token.quoted === "none") {
      endOfOptions = true;
      seenOption = true;
      continue;
    }
    if (
      !endOfOptions &&
      token.quoted === "none" &&
      token.value.startsWith("-") &&
      token.value !== "-"
    ) {
      seenOption = true;
      const eq = token.value.indexOf("=");
      if (eq !== -1) {
        options.push({
          name: token.value.slice(0, eq),
          value: token.value.slice(eq + 1),
        });
      } else {
        options.push({ name: token.value });
      }
      continue;
    }
    if (!seenOption && token.quoted === "none") {
      commandPath.push(token.value);
    }
    // Bare words after the first option are positional arguments.
  }
  return { commandPath, options };
}

/* ------------------------------------------------------------------ */
/* Prompts and heredocs                                                 */
/* ------------------------------------------------------------------ */

interface StrippedPrompt {
  /** The line with the prompt removed. */
  text: string;
  /** Number of characters removed from the front of the line. */
  stripped: number;
}

/**
 * Strip one leading shell prompt — `$`, `>`, `%`, `PS>` (optionally
 * `PS <path>>`), or `user@host:path$` — and nothing else. Only the
 * prompt is removed; the command itself is returned untouched, and
 * nothing is executed. A `$` / `>` / `%` needs a following space so
 * `$HOME` or `>file` is never mistaken for a prompt.
 */
export function stripPrompt(line: string): StrippedPrompt {
  const indent = /^[ \t]*/.exec(line)?.[0].length ?? 0;
  const rest = line.slice(indent);
  let promptLength = 0;

  const psMatch = /^PS(?:[ \t]+[^>\r\n]*)?>/.exec(rest);
  if (psMatch !== null) {
    promptLength = psMatch[0].length;
  } else {
    const hostMatch =
      /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:[^\s$]*\$/.exec(rest);
    if (hostMatch !== null) {
      promptLength = hostMatch[0].length;
    }
  }
  if (promptLength === 0) {
    if (/^[$>%] /.test(rest)) {
      promptLength = 1;
    } else if (rest === "$" || rest === ">" || rest === "%") {
      promptLength = 1;
    }
  }
  if (promptLength === 0) {
    return { text: line, stripped: 0 };
  }
  const after = rest.slice(promptLength).replace(/^[ \t]+/, "");
  const stripped = indent + (rest.length - after.length);
  return { text: after, stripped };
}

/**
 * Find an unquoted heredoc operator (`<<` / `<<-`) in a line. Returns
 * the operator offset and the delimiter word, or null. `<<<` is a
 * herestring, not a heredoc, and is not reported.
 */
function findHeredoc(
  line: string,
): { index: number; delimiter: string } | null {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i + 1 < line.length; i += 1) {
    const ch = line[i] as string;
    if (ch === "\\" && !inSingle) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === "<" && line[i + 1] === "<" && line[i + 2] !== "<") {
      let j = i + 2;
      if (line[j] === "-") j += 1;
      while (line[j] === " " || line[j] === "\t") j += 1;
      let quote = "";
      if (line[j] === "'" || line[j] === '"') {
        quote = line[j] as string;
        j += 1;
      }
      const start = j;
      while (j < line.length && /[A-Za-z0-9_-]/.test(line[j] as string)) {
        j += 1;
      }
      if (j === start) continue;
      if (quote !== "" && line[j] !== quote) continue;
      return { index: i, delimiter: line.slice(start, j) };
    }
  }
  return null;
}
