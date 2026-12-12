/**
 * P043 DocCommandLint — pure lexical shell tokenizer (T004).
 *
 * Splits one shell line into tokens and command-chain segments using only
 * string scanning. It never evaluates, executes, or spawns anything:
 * there is no `eval`, no `exec`, no `child_process`, and no shell
 * involved anywhere in this module (PROJECT_BOOK.md §5.2, §10.1).
 *
 * Supported subset (IMPLEMENTATION_PLAN.md §5 T004):
 *
 * - simple commands: bare words, single/double quotes, backslash escapes;
 * - options: `--long`, `--long=value`, `-s`, combined short flags;
 * - command chains split on top-level `|`, `&&`, `||`, `;`, `&`;
 * - redirections (`>`, `>>`, `<`, `2>`, …): the operator and the file
 *   word that follows it are dropped — a redirect target is data, not a
 *   command or an option;
 * - `#` comments (a `#` that starts a word) truncate the line;
 * - leading `NAME=value` assignments are dropped (they are environment
 *   prefixes, not commands).
 *
 * Anything outside the subset is reported as unverifiable instead of
 * guessed at (PROJECT_BOOK.md §5.2 step 5): variable/command/process
 * expansion, unclosed quotes, line continuations, heredocs, compound
 * commands (`if`/`for`/`while`/subshells), and glob characters in the
 * executable position. The caller records those as `UNVERIFIABLE`
 * references; they must never become deterministic "unknown command"
 * diagnostics (that decision belongs to T008, which needs a complete
 * registry before it may claim anything).
 */

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

/** One lexical token. `value` is the de-quoted word. */
export interface ShellToken {
  /** De-quoted token text. */
  value: string;
  /** The token exactly as written (including quotes/escapes). */
  raw: string;
  /** How the token was quoted, if at all. */
  quoted: "none" | "single" | "double" | "mixed";
  /** 0-based offset of the token inside the input line. */
  start: number;
  /** 0-based offset just past the token inside the input line. */
  end: number;
}

/** Machine-readable reason a line could not be safely tokenized. */
export type UnverifiableReason =
  | "variable-expansion"
  | "command-substitution"
  | "process-substitution"
  | "unclosed-quote"
  | "line-continuation"
  | "heredoc"
  | "compound-command"
  | "glob-expansion";

/** Result of tokenizing one shell line. */
export type TokenizeOutcome =
  | {
      ok: true;
      /**
       * The line split into command segments. Chain operators (`|`,
       * `&&`, `||`, `;`, `&`) separate segments and are not tokens.
       * Redirection operators and their file words are dropped.
       * A segment may be empty (e.g. a line that was only a comment).
       */
      segments: ShellToken[][];
    }
  | {
      ok: false;
      reason: UnverifiableReason;
      /** Short human-readable explanation (no input is echoed verbatim). */
      message: string;
    };

/** Shell keywords / constructs that open a compound command. */
export const COMPOUND_COMMAND_KEYWORDS: readonly string[] = [
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "select",
  "function",
  "time",
  "coproc",
  "{",
  "}",
  "(",
  ")",
  "[[",
  "]]",
];

/** Keywords whose arguments are environment assignments, not commands. */
const ASSIGNMENT_KEYWORDS: ReadonlySet<string> = new Set([
  "export",
  "declare",
  "local",
  "readonly",
  "typeset",
]);

/** `NAME=value` — a leading environment assignment. */
const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * Tokenize one shell line (prompt already stripped by the caller).
 *
 * Returns `{ ok: true, segments }` for the supported subset, or
 * `{ ok: false, reason, message }` when the line uses shell features
 * this tokenizer cannot safely restore. Never throws for line content.
 */
export function tokenizeShellLine(line: string): TokenizeOutcome {
  if (hasUnquotedLineContinuation(line)) {
    return fail(
      "line-continuation",
      "Line ends with a continuation backslash; the command spans multiple lines.",
    );
  }

  const tokens: ShellToken[] = [];
  const length = line.length;
  let i = 0;
  // True when the next word starts a new chain segment.
  let segmentStart = true;

  while (i < length) {
    const ch = line[i] as string;

    // Whitespace separates tokens.
    if (ch === " " || ch === "\t" || ch === "\r") {
      i += 1;
      continue;
    }

    // A `#` that starts a word begins a comment: the rest is not code.
    if (ch === "#" && isWordStart(line, i, tokens)) {
      break;
    }

    // Redirection first: `&>` / `2>` start with `&` / a digit, which the
    // chain-operator check below would otherwise misread.
    const redirect = matchRedirect(line, i);
    if (redirect !== null) {
      if (redirect.kind === "heredoc") {
        return fail(
          "heredoc",
          "Heredoc input spans multiple lines and cannot be restored from one line.",
        );
      }
      i = redirect.end;
      // Skip the file word that follows the operator.
      i = skipWhitespace(line, i);
      if (i < length) {
        const skipped = scanWord(line, i, false);
        if (skipped.outcome !== undefined) {
          return skipped.outcome;
        }
        i = skipped.end;
      }
      continue;
    }

    // Chain operators split segments; they are recorded as separators.
    if (ch === "|" || ch === ";" || ch === "&") {
      const opLength =
        line.startsWith("||", i) || line.startsWith("&&", i) ? 2 : 1;
      tokens.push({
        value: "\0SEGMENT\0",
        raw: line.slice(i, i + opLength),
        quoted: "none",
        start: i,
        end: i + opLength,
      });
      segmentStart = true;
      i += opLength;
      continue;
    }

    const scanned = scanWord(line, i, segmentStart);
    if (scanned.outcome !== undefined) {
      return scanned.outcome;
    }
    tokens.push(scanned.token);
    segmentStart = false;
    i = scanned.end;
  }

  return { ok: true, segments: splitSegments(tokens) };
}

/* ------------------------------------------------------------------ */
/* Segment splitting / assignment stripping                            */
/* ------------------------------------------------------------------ */

/** Split a flat token list into chain segments at separator tokens. */
export function splitSegments(tokens: readonly ShellToken[]): ShellToken[][] {
  const segments: ShellToken[][] = [[]];
  for (const token of tokens) {
    if (token.value === "\0SEGMENT\0") {
      segments.push([]);
      continue;
    }
    (segments[segments.length - 1] as ShellToken[]).push(token);
  }
  return segments;
}

/**
 * Drop leading `NAME=value` assignments (and leading assignment
 * keywords such as `export`) from a segment. The remainder is the
 * command itself. An assignment value that needs expansion has already
 * been rejected by the tokenizer, so anything left here is literal.
 */
export function stripLeadingAssignments(
  segment: readonly ShellToken[],
): ShellToken[] {
  let index = 0;
  while (index < segment.length) {
    const token = segment[index] as ShellToken;
    if (ASSIGNMENT_KEYWORDS.has(token.value) && token.quoted === "none") {
      index += 1;
      continue;
    }
    if (token.quoted === "none" && ASSIGNMENT_RE.test(token.value)) {
      index += 1;
      continue;
    }
    break;
  }
  return segment.slice(index);
}

/* ------------------------------------------------------------------ */
/* Word scanning                                                       */
/* ------------------------------------------------------------------ */

interface ScanResult {
  token: ShellToken;
  end: number;
  outcome?: TokenizeOutcome;
}

function fail(reason: UnverifiableReason, message: string): TokenizeOutcome {
  return { ok: false, reason, message };
}

/** True when position `i` starts a word (start of line / after space). */
function isWordStart(
  line: string,
  i: number,
  tokens: readonly ShellToken[],
): boolean {
  if (i === 0) return true;
  const prev = line[i - 1] as string;
  if (prev === " " || prev === "\t" || prev === "\r") return true;
  // After a chain separator the next word also starts fresh.
  return (
    tokens.length > 0 &&
    (tokens[tokens.length - 1] as ShellToken).value === "\0SEGMENT\0"
  );
}

/** A `\` as the last character continues the line (outside quotes). */
function hasUnquotedLineContinuation(line: string): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] as string;
    if (ch === "\\" && !inSingle) {
      // An escaped char is literal; a trailing one continues the line.
      if (i + 1 >= line.length) return true;
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
  }
  return false;
}

/**
 * Match a redirection operator at `i`. Returns its end offset, whether
 * it is a heredoc, or null when there is no operator here. A leading
 * digit (`2>`) or `&` (`&>`) is part of the operator.
 *
 * `<<` / `<<-` is a heredoc (multi-line input follows); `<<<` is a
 * herestring (single word follows) and is treated as a plain redirect.
 */
function matchRedirect(
  line: string,
  i: number,
): { end: number; kind: "redirect" | "heredoc" } | null {
  let j = i;
  const first = line[j] as string;
  if (first === "&" && (line[j + 1] === ">" || line[j + 1] === "<")) {
    j += 1;
  } else if (
    /[0-9]/.test(first) &&
    (line[j + 1] === ">" || line[j + 1] === "<")
  ) {
    j += 1;
  }
  const op = line[j] as string | undefined;
  if (op !== ">" && op !== "<") return null;
  const opStart = j;
  j += 1;
  // `>>`, `<<`, `>|`, `<>`, `>&`, `<&`.
  if (line[j] === op || line[j] === "|" || line[j] === "&") {
    j += 1;
  }
  const opText = line.slice(opStart, j);
  if (op === "<" && opText === "<<") {
    if (line[j] === "<") {
      // `<<<` is a herestring (one word follows), not a heredoc.
      return { end: j + 1, kind: "redirect" };
    }
    // `<<-` (strip-tabs heredoc) — the `-` is part of the operator.
    if (line[j] === "-") j += 1;
    return { end: j, kind: "heredoc" };
  }
  return { end: j, kind: "redirect" };
}

function skipWhitespace(line: string, i: number): number {
  while (i < line.length && /[ \t\r]/.test(line[i] as string)) i += 1;
  return i;
}

/**
 * Scan one word starting at `i`. Handles single quotes (literal),
 * double quotes (expansion inside is unverifiable), backslash escapes,
 * and unquoted `$` expansion. Returns the token plus the offset just
 * past it, or an `{ outcome }` failure. `segmentStart` is true when the
 * word is the first word of a chain segment (its position decides
 * glob/compound handling).
 */
function scanWord(line: string, i: number, segmentStart: boolean): ScanResult {
  const start = i;
  let value = "";
  let raw = "";
  let quoted: ShellToken["quoted"] = "none";
  let hasGlob = false;

  const pushQuoted = (kind: "single" | "double" | "mixed"): void => {
    quoted = quoted === "none" ? kind : "mixed";
  };

  while (i < line.length) {
    const ch = line[i] as string;

    // Word terminators (outside quotes).
    if (ch === " " || ch === "\t" || ch === "\r") break;
    if (ch === "|" || ch === ";" || ch === "&" || ch === ">" || ch === "<") {
      break;
    }

    if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      if (end === -1) {
        return {
          token: { value, raw, quoted, start, end: i },
          end: i,
          outcome: fail(
            "unclosed-quote",
            "Single-quoted string is not closed on this line.",
          ),
        };
      }
      pushQuoted("single");
      value += line.slice(i + 1, end);
      raw += line.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    if (ch === '"') {
      const scanned = scanDoubleQuoted(line, i);
      if (scanned.outcome !== undefined) {
        return {
          token: { value, raw, quoted, start, end: i },
          end: i,
          outcome: scanned.outcome,
        };
      }
      pushQuoted("double");
      value += scanned.value;
      raw += scanned.raw;
      i = scanned.end;
      continue;
    }

    if (ch === "\\") {
      const next = line[i + 1];
      if (next === undefined) {
        // Trailing backslash: line continuation (checked up front, but
        // keep the guard for safety).
        return {
          token: { value, raw, quoted, start, end: i },
          end: i,
          outcome: fail(
            "line-continuation",
            "Line ends with a continuation backslash.",
          ),
        };
      }
      value += next;
      raw += line.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (ch === "`") {
      return {
        token: { value, raw, quoted, start, end: i },
        end: i,
        outcome: fail(
          "command-substitution",
          "Backtick command substitution cannot be restored statically.",
        ),
      };
    }

    if (ch === "$") {
      const outcome = checkDollar(line, i);
      if (outcome !== undefined) {
        return {
          token: { value, raw, quoted, start, end: i },
          end: i,
          outcome,
        };
      }
      // A lone `$` followed by a word boundary is a literal dollar.
      value += ch;
      raw += ch;
      i += 1;
      continue;
    }

    if (ch === "*" || ch === "?" || ch === "[") {
      hasGlob = true;
    }
    if (ch === "(" && segmentStart && value === "" && i === start) {
      return {
        token: { value, raw, quoted, start, end: i },
        end: i,
        outcome: fail(
          "compound-command",
          "Subshell or command grouping cannot be restored from one line.",
        ),
      };
    }
    if (ch === "<" && segmentStart && value === "" && i === start) {
      // `<(` / `>(` process substitution at the start of a segment.
      const next = line[i + 1];
      if (next === "(") {
        return {
          token: { value, raw, quoted, start, end: i },
          end: i,
          outcome: fail(
            "process-substitution",
            "Process substitution cannot be restored statically.",
          ),
        };
      }
    }

    value += ch;
    raw += ch;
    i += 1;
  }

  if (hasGlob && segmentStart) {
    return {
      token: { value, raw, quoted, start, end: i },
      end: i,
      outcome: fail(
        "glob-expansion",
        "Glob characters in the executable position cannot be resolved statically.",
      ),
    };
  }

  return { token: { value, raw, quoted, start, end: i }, end: i };
}

/** Scan a double-quoted string starting at the `"` at `i`. */
function scanDoubleQuoted(
  line: string,
  i: number,
): { value: string; raw: string; end: number; outcome?: TokenizeOutcome } {
  let value = "";
  let j = i + 1;
  while (j < line.length) {
    const ch = line[j] as string;
    if (ch === '"') {
      return { value, raw: line.slice(i, j + 1), end: j + 1 };
    }
    if (ch === "\\") {
      const next = line[j + 1];
      if (next === '"' || next === "\\" || next === "$" || next === "`") {
        value += next;
        j += 2;
        continue;
      }
      // Other backslash sequences stay literal inside double quotes.
      value += ch;
      j += 1;
      continue;
    }
    if (ch === "`") {
      return {
        value,
        raw: line.slice(i, j),
        end: j,
        outcome: fail(
          "command-substitution",
          "Backtick command substitution cannot be restored statically.",
        ),
      };
    }
    if (ch === "$") {
      const outcome = checkDollar(line, j);
      if (outcome !== undefined) {
        return { value, raw: line.slice(i, j), end: j, outcome };
      }
      value += ch;
      j += 1;
      continue;
    }
    value += ch;
    j += 1;
  }
  return {
    value,
    raw: line.slice(i),
    end: line.length,
    outcome: fail(
      "unclosed-quote",
      "Double-quoted string is not closed on this line.",
    ),
  };
}

/**
 * Check a `$` at position `i`. Returns an unverifiable outcome when the
 * `$` starts an expansion (`$VAR`, `${…}`, `$(…)`, `$?`, …); returns
 * `undefined` when the `$` is literal (followed by a word boundary).
 */
function checkDollar(line: string, i: number): TokenizeOutcome | undefined {
  const next = line[i + 1];
  if (
    next === undefined ||
    next === " " ||
    next === "\t" ||
    next === "\r" ||
    next === '"' ||
    next === "'"
  ) {
    return undefined; // Lone `$` — literal.
  }
  if (next === "(") {
    // `$(…)` command substitution, `$((…))` arithmetic.
    return fail(
      "command-substitution",
      "Command substitution cannot be restored statically.",
    );
  }
  if (next === "{") {
    return fail(
      "variable-expansion",
      "Brace variable expansion cannot be restored statically.",
    );
  }
  if (/[A-Za-z_0-9?!@*#$-]/.test(next)) {
    return fail(
      "variable-expansion",
      "Variable expansion cannot be restored statically.",
    );
  }
  return undefined;
}
