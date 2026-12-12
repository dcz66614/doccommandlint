/**
 * P043 DocCommandLint — Gemini CLI adapter (T006).
 *
 * Statically parses Gemini CLI slash command definitions from a configured
 * Gemini CLI source root and emits `slash-command` registry entries
 * (PROJECT_BOOK.md §3.3, §5.3; IMPLEMENTATION_PLAN.md §5 T006).
 *
 * What it reads:
 *
 * - `<sourceRoot>/packages/cli/src/ui/commands/` (recursively), `.ts`
 *   files only. Each file is parsed with the TypeScript Compiler API
 *   (`ts.createSourceFile`) — read-only AST inspection. The adapter never
 *   loads, imports or executes any TypeScript file, never spawns a
 *   process, and never touches the network. A command whose `action`
 *   would throw or exit if called is still only ever parsed, never run.
 *
 * Supported static registration shapes (anything else is a gap, never a
 * silent skip — see the completeness rules below):
 *
 * - S1 — typed command object literal:
 *   `export const helpCommand: SlashCommand = { name: "help", altNames: ["?"], ... }`
 *   (`as SlashCommand` / `satisfies SlashCommand` spellings are accepted
 *   too; the object literal may also be a local, non-exported const that
 *   is default-exported or re-exported by name).
 * - S2 — command array:
 *   `export const COMMANDS: SlashCommand[] = [{ name: "a", ... }, ...]`
 *   (or `Array<SlashCommand>`).
 * - S3 — default-exported object literal:
 *   `export default { name: "clear", ... }` (with optional `as` /
 *   `satisfies`).
 * - S4 — nested sub-commands: a recognised command literal may carry a
 *   `subCommands: [{ name: "add", ... }, ...]` array; each nested literal
 *   is resolved recursively and yields the path `["parent", "child"]`.
 *
 * Only statically determinable string values count:
 *
 * - `name` must be a string literal (or an identifier bound in the same
 *   file to a top-level `const` string literal, followed up to a small
 *   fixed depth). Any other expression (call, template with substitutions,
 *   concatenation, imported binding, non-string literal) is a gap.
 * - `altNames` (and the fallback spelling `aliases`) must be an array
 *   literal whose elements are all string literals (or identifiers bound
 *   in the same file to top-level `const` string literals / string-array
 *   literals). Any other element is a gap.
 * - A spread element (`...x`) inside a command literal is only accepted
 *   when `x` resolves in the same file to a top-level `const` object
 *   literal; any other spread is a gap (it could carry `name` /
 *   `altNames` we cannot see).
 *
 * Completeness is fail-closed (PROJECT_BOOK.md §3.2, §5.3):
 *
 * - `complete` only when at least one command was found, every file
 *   parsed cleanly, every command literal was fully statically resolved,
 *   and no gap was recorded anywhere.
 * - Any gap — dynamic `name`/`altNames`/`subCommands`, call-expression
 *   registration, a function whose return type mentions `SlashCommand`
 *   (a command factory), a top-level call statement, a re-export that
 *   points outside the commands directory, a syntax error, a `.tsx`
 *   file in the commands directory, or two files defining the same slash
 *   path — downgrades the registry to `partial`. The affected entry is
 *   marked `partial` when the gap is scoped to one entry; otherwise the
 *   registry-level flag carries it.
 * - Missing `sourceRoot`, a missing/unreadable commands directory, or a
 *   scan that found zero commands and no trace of any yields `unknown`:
 *   zero commands from a Gemini source root means the layout assumption
 *   failed, not that the registry is empty. When zero commands were
 *   resolved but command-shaped evidence was seen (a gap), the result is
 *   `partial` instead: the registry is known to be incomplete.
 *
 * Files that are not command definitions are skipped without a gap:
 * `*.test.ts`, `*.spec.ts`, `*.d.ts`, anything under `__tests__/` or
 * `node_modules/`, and symlinks (never followed out of the tree).
 * A file that parses cleanly but defines no command and no command-like
 * statement (e.g. a local types/helpers file) contributes nothing.
 *
 * All fixtures used by the tests for this module are synthetic, written
 * for this task; no Gemini upstream source is downloaded or copied.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import type {
  CommandRegistry,
  RegistryCompleteness,
  RegistryEntry,
  RegistrySource,
  TargetConfig,
} from "../../core/types.js";

/** Commands directory relative to a Gemini CLI source root. */
export const GEMINI_COMMANDS_DIR = path.posix.join(
  "packages",
  "cli",
  "src",
  "ui",
  "commands",
);

/** Property names accepted for a command's aliases. */
const ALIAS_PROPS = ["altNames", "aliases"] as const;

const MAX_IDENTIFIER_DEPTH = 5;

/** Result of parsing one TypeScript source file. */
export interface ParsedGeminiFile {
  /** Entries found in this file (possibly empty). */
  entries: RegistryEntry[];
  /** Human-readable notes; non-empty exactly when a gap was recorded. */
  notes: string[];
  /** True when the file contained something that could hide commands. */
  hasGap: boolean;
}

export interface LoadGeminiOptions {
  version?: string;
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/**
 * Parse diagnostics of a source file. `parseDiagnostics` exists on the
 * `SourceFile` object at runtime but is not in the public type
 * declarations, so it is read through a narrow structural cast.
 */
function parseDiagnosticsOf(
  sf: ts.SourceFile,
): readonly ts.DiagnosticWithLocation[] {
  const withDiagnostics = sf as unknown as {
    parseDiagnostics?: readonly ts.DiagnosticWithLocation[];
  };
  return withDiagnostics.parseDiagnostics ?? [];
}

/** True when the type text names the slash-command type. */
function mentionsSlashCommand(node: ts.Node | undefined): boolean {
  if (node === undefined) return false;
  return node.getText().includes("SlashCommand");
}

/**
 * Strip `as X` / `satisfies X` wrappers, returning the inner expression
 * (and whether any wrapper mentioned `SlashCommand`).
 */
function unwrapAssertion(expr: ts.Expression): {
  inner: ts.Expression;
  assertedSlashCommand: boolean;
} {
  let current = expr;
  let asserted = false;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    if (
      (ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) &&
      mentionsSlashCommand(current.type)
    ) {
      asserted = true;
    }
    current = current.expression;
  }
  return { inner: current, assertedSlashCommand: asserted };
}

/** A top-level `const NAME = <literal>` binding, for static resolution. */
interface LocalBinding {
  /** String literal value, for `const NAME = "x"`. */
  stringValue?: string;
  /** String-array literal value, for `const NAME = ["a", "b"]`. */
  stringArrayValue?: string[];
  /** Object literal value, for `const NAME = { ... }`. */
  objectValue?: ts.ObjectLiteralExpression;
}

/**
 * Collect the top-level `const` bindings of one file whose initializers
 * are statically readable: string literals, string-array literals and
 * object literals. Everything else is not a binding (dynamic values are
 * never resolved — they are gaps where a command field needs them).
 */
function collectLocalBindings(sf: ts.SourceFile): Map<string, LocalBinding> {
  const bindings = new Map<string, LocalBinding>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
      const { inner } = unwrapAssertion(decl.initializer);
      if (ts.isStringLiteral(inner)) {
        bindings.set(decl.name.text, { stringValue: inner.text });
      } else if (ts.isArrayLiteralExpression(inner)) {
        const values: string[] = [];
        let allStrings = true;
        for (const el of inner.elements) {
          if (ts.isStringLiteral(el)) {
            values.push(el.text);
          } else {
            allStrings = false;
            break;
          }
        }
        if (allStrings) {
          bindings.set(decl.name.text, { stringArrayValue: values });
        }
      } else if (ts.isObjectLiteralExpression(inner)) {
        bindings.set(decl.name.text, { objectValue: inner });
      }
    }
  }
  return bindings;
}

/**
 * Resolve an identifier to a string literal through local `const`
 * bindings, following chains up to MAX_IDENTIFIER_DEPTH. Returns
 * `undefined` when the identifier is not a statically known string.
 */
function resolveStringIdentifier(
  name: string,
  bindings: Map<string, LocalBinding>,
  source: Map<string, ts.Expression>,
): string | undefined {
  // `source` maps binding names to their raw initializer expressions so
  // identifier-to-identifier chains (`const A = B`) can be followed.
  let current = name;
  for (let depth = 0; depth < MAX_IDENTIFIER_DEPTH; depth += 1) {
    const binding = bindings.get(current);
    if (binding?.stringValue !== undefined) return binding.stringValue;
    const expr = source.get(current);
    if (expr !== undefined && ts.isIdentifier(expr)) {
      current = expr.text;
      continue;
    }
    return undefined;
  }
  return undefined;
}

/** Raw initializer expressions of top-level const identifiers. */
function collectIdentifierSources(sf: ts.SourceFile): Map<string, ts.Expression> {
  const sources = new Map<string, ts.Expression>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer !== undefined) {
        sources.set(decl.name.text, unwrapAssertion(decl.initializer).inner);
      }
    }
  }
  return sources;
}

interface FieldResult<T> {
  /** Statically determined value, when the field could be resolved. */
  value?: T;
  /** True when the field was present but could not be resolved. */
  unresolved: boolean;
}

function readNameField(
  literal: ts.ObjectLiteralExpression,
  bindings: Map<string, LocalBinding>,
  sources: Map<string, ts.Expression>,
): FieldResult<string> {
  // Later properties override earlier ones in an object literal, so the
  // last `name` property wins.
  let last: ts.PropertyAssignment | undefined;
  for (const prop of literal.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) continue;
    if (prop.name.text !== "name") continue;
    last = prop;
  }
  if (last === undefined) return { unresolved: false };
  if (ts.isStringLiteral(last.initializer)) {
    return { value: last.initializer.text, unresolved: false };
  }
  if (ts.isIdentifier(last.initializer)) {
    const resolved = resolveStringIdentifier(
      last.initializer.text,
      bindings,
      sources,
    );
    if (resolved !== undefined) {
      return { value: resolved, unresolved: false };
    }
  }
  return { unresolved: true };
}

function readAliasesField(
  literal: ts.ObjectLiteralExpression,
  bindings: Map<string, LocalBinding>,
  sources: Map<string, ts.Expression>,
): FieldResult<string[]> {
  // Last property wins, as with `name`.
  let last: ts.PropertyAssignment | undefined;
  for (const prop of literal.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) continue;
    if (!(ALIAS_PROPS as readonly string[]).includes(prop.name.text)) continue;
    last = prop;
  }
  if (last === undefined) return { value: [], unresolved: false };
  const init = last.initializer;
  if (ts.isArrayLiteralExpression(init)) {
    const aliases: string[] = [];
    for (const el of init.elements) {
      if (ts.isStringLiteral(el)) {
        aliases.push(el.text);
      } else if (ts.isIdentifier(el)) {
        const resolved = resolveStringIdentifier(el.text, bindings, sources);
        if (resolved === undefined) return { unresolved: true };
        aliases.push(resolved);
      } else {
        return { unresolved: true };
      }
    }
    return { value: aliases, unresolved: false };
  }
  if (ts.isIdentifier(init)) {
    const binding = bindings.get(init.text);
    if (binding?.stringArrayValue !== undefined) {
      return { value: [...binding.stringArrayValue], unresolved: false };
    }
    const resolved = resolveStringIdentifier(init.text, bindings, sources);
    if (resolved !== undefined) {
      return { value: [resolved], unresolved: false };
    }
  }
  return { unresolved: true };
}

/**
 * Read the `subCommands` array of a command literal. Returns no `value`
 * when the field is absent; `unresolved` when the field is present but is
 * not a readable array of object literals.
 */
function readSubCommandsField(
  literal: ts.ObjectLiteralExpression,
): FieldResult<ts.ObjectLiteralExpression[]> {
  let last: ts.PropertyAssignment | undefined;
  for (const prop of literal.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) continue;
    if (prop.name.text !== "subCommands") continue;
    last = prop;
  }
  if (last === undefined) return { unresolved: false };
  if (!ts.isArrayLiteralExpression(last.initializer)) {
    return { unresolved: true };
  }
  const nested: ts.ObjectLiteralExpression[] = [];
  for (const el of last.initializer.elements) {
    const { inner } = unwrapAssertion(el);
    if (!ts.isObjectLiteralExpression(inner)) {
      return { unresolved: true };
    }
    nested.push(inner);
  }
  return { value: nested, unresolved: false };
}

interface CommandLiteralResult {
  entries: RegistryEntry[];
  /** True when this literal had a gap (entry emitted partial, or none). */
  hasGap: boolean;
  notes: string[];
}

/**
 * Turn one recognised command object literal into registry entries
 * (itself plus its nested `subCommands`, recursively). A literal whose
 * `name` cannot be statically determined yields no entry and is a gap;
 * a literal with an unresolvable `altNames`/`subCommands` yields an
 * entry marked `partial` with the aliases that could be determined.
 */
function entriesFromCommandLiteral(
  literal: ts.ObjectLiteralExpression,
  sf: ts.SourceFile,
  bindings: Map<string, LocalBinding>,
  sources: Map<string, ts.Expression>,
  targetId: string,
  sourcePath: string,
  parentPath: string[],
  version: string | undefined,
  depth: number,
): CommandLiteralResult {
  const notes: string[] = [];
  const entries: RegistryEntry[] = [];
  let hasGap = false;
  const where = `line ${lineOf(sf, literal)}`;

  // Spread elements: only a spread of a locally bound object literal can
  // be resolved statically; anything else may hide name/altNames.
  let effectiveLiteral = literal;
  const spreads = literal.properties.filter(ts.isSpreadAssignment);
  if (spreads.length > 0) {
    const mergedProps: ts.ObjectLiteralElementLike[] = [];
    let spreadGap = false;
    for (const prop of literal.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (
          ts.isIdentifier(prop.expression) &&
          bindings.get(prop.expression.text)?.objectValue !== undefined
        ) {
          mergedProps.push(
            ...bindings.get(prop.expression.text)!.objectValue!.properties,
          );
        } else {
          spreadGap = true;
        }
        continue;
      }
      mergedProps.push(prop);
    }
    if (spreadGap) {
      hasGap = true;
      notes.push(
        `${where}: command literal spreads a value that cannot be resolved statically; name/aliases may be hidden`,
      );
    }
    effectiveLiteral = ts.factory.createObjectLiteralExpression(mergedProps);
  }

  const name = readNameField(effectiveLiteral, bindings, sources);
  if (name.unresolved) {
    return {
      entries,
      hasGap: true,
      notes: [
        ...notes,
        `${where}: command "name" is not a static string literal; command not emitted`,
      ],
    };
  }
  if (name.value === undefined || name.value.length === 0) {
    return {
      entries,
      hasGap: true,
      notes: [
        ...notes,
        `${where}: command literal has no static "name" property; not a recognisable command definition`,
      ],
    };
  }
  const commandPath = [...parentPath, name.value];

  const aliases = readAliasesField(effectiveLiteral, bindings, sources);
  if (aliases.unresolved) {
    hasGap = true;
    notes.push(
      `${where}: command ${JSON.stringify(name.value)} has a non-static "altNames"/"aliases" value; aliases may be incomplete`,
    );
  }

  const subCommands = readSubCommandsField(effectiveLiteral);
  if (subCommands.unresolved) {
    hasGap = true;
    notes.push(
      `${where}: command ${JSON.stringify(name.value)} has a non-static "subCommands" value; nested commands may be missed`,
    );
  }

  const entry: RegistryEntry = {
    targetId,
    kind: "slash-command",
    path: commandPath,
    aliases: aliases.value ?? [],
    options: [],
    sourceKind: "source-ast",
    completeness: hasGap ? "partial" : "complete",
    sourcePath,
  };
  if (version !== undefined) entry.version = version;
  entries.push(entry);

  if (subCommands.value !== undefined && subCommands.value.length > 0) {
    if (depth < 10) {
      for (const nested of subCommands.value) {
        const child = entriesFromCommandLiteral(
          nested,
          sf,
          bindings,
          sources,
          targetId,
          sourcePath,
          commandPath,
          version,
          depth + 1,
        );
        entries.push(...child.entries);
        if (child.hasGap) {
          hasGap = true;
          // A gap in a nested command also makes the parent entry partial:
          // the parent's command set is not fully known.
          entry.completeness = "partial";
        }
        notes.push(...child.notes);
      }
    } else {
      hasGap = true;
      entry.completeness = "partial";
      notes.push(
        `${where}: command ${JSON.stringify(name.value)} nests subCommands deeper than the supported depth; nested commands may be missed`,
      );
    }
  }

  return { entries, hasGap, notes };
}

/**
 * Parse one TypeScript source file for Gemini slash command definitions.
 * Pure (no I/O): the caller supplies the source text and the path the
 * file will be recorded under. Never throws on malformed input — a file
 * that cannot be parsed yields `hasGap: true` with a note.
 */
export function parseGeminiSourceFile(
  sourceText: string,
  sourcePath: string,
  targetId: string,
  version?: string,
): ParsedGeminiFile {
  const notes: string[] = [];
  const entries: RegistryEntry[] = [];
  let hasGap = false;

  const sf = ts.createSourceFile(
    sourcePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const parseErrors = parseDiagnosticsOf(sf);
  if (parseErrors.length > 0) {
    const first = parseErrors[0];
    const line = sf.getLineAndCharacterOfPosition(first.start ?? 0).line + 1;
    return {
      entries,
      hasGap: true,
      notes: [
        `line ${line}: file has a syntax error and could not be parsed: ${ts.flattenDiagnosticMessageText(first.messageText, " ")}; commands in this file may be missed`,
      ],
    };
  }

  const bindings = collectLocalBindings(sf);
  const sources = collectIdentifierSources(sf);

  // Variable declarations that are themselves command definitions.
  const commandVariables = new Map<string, ts.ObjectLiteralExpression>();
  const arrayVariables = new Map<string, ts.ArrayLiteralExpression>();

  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
        const { inner, assertedSlashCommand } = unwrapAssertion(decl.initializer);
        const typed =
          assertedSlashCommand || mentionsSlashCommand(decl.type);
        if (ts.isObjectLiteralExpression(inner)) {
          // S1: typed command object, or an object literal that carries a
          // static `name` (a command-shaped literal). An untyped literal
          // without a static name is not a command — it is left alone
          // (helpers / plain data), not a gap.
          if (typed) {
            commandVariables.set(decl.name.text, inner);
          } else {
            const probe = readNameField(inner, bindings, sources);
            if (!probe.unresolved && probe.value !== undefined && probe.value.length > 0) {
              commandVariables.set(decl.name.text, inner);
            }
          }
        } else if (ts.isArrayLiteralExpression(inner)) {
          // S2: a command array — typed `SlashCommand[]`, or an array
          // whose elements are all command-shaped object literals.
          const isCommandArray =
            typed ||
            inner.elements.every((el) => {
              const { inner: elInner } = unwrapAssertion(el);
              if (!ts.isObjectLiteralExpression(elInner)) return false;
              const probe = readNameField(elInner, bindings, sources);
              return (
                !probe.unresolved &&
                probe.value !== undefined &&
                probe.value.length > 0
              );
            });
          if (isCommandArray && inner.elements.length > 0) {
            arrayVariables.set(decl.name.text, inner);
          } else if (typed) {
            // A typed command array that is empty or unreadable is a gap:
            // the declaration claims commands exist here.
            hasGap = true;
            notes.push(
              `line ${lineOf(sf, decl)}: typed SlashCommand array ${JSON.stringify(decl.name.text)} could not be resolved to static command literals`,
            );
          }
        } else if (typed) {
          // Typed as SlashCommand but initialised dynamically (call,
          // identifier, …): a command exists here that we cannot see.
          hasGap = true;
          notes.push(
            `line ${lineOf(sf, decl)}: ${JSON.stringify(decl.name.text)} is typed SlashCommand but its initializer is not a static object literal; the command may be missed`,
          );
        }
      }
      continue;
    }

    if (ts.isFunctionDeclaration(stmt)) {
      // A command factory: commands can be produced at runtime.
      if (mentionsSlashCommand(stmt.type)) {
        hasGap = true;
        notes.push(
          `line ${lineOf(sf, stmt)}: function ${stmt.name?.text ?? "?"} returns SlashCommand; commands it produces cannot be determined statically`,
        );
      }
      continue;
    }

    if (ts.isClassDeclaration(stmt)) {
      // A class is not a command registration shape we recognise; a
      // class that implements/extends something SlashCommand-shaped
      // could hide a command.
      const heritage = stmt.heritageClauses ?? [];
      if (
        heritage.some((clause) =>
          clause.types.some((t) => mentionsSlashCommand(t.expression)),
        )
      ) {
        hasGap = true;
        notes.push(
          `line ${lineOf(sf, stmt)}: class ${stmt.name?.text ?? "?"} is SlashCommand-shaped; commands it registers cannot be determined statically`,
        );
      }
      continue;
    }

    if (ts.isExpressionStatement(stmt)) {
      // A top-level call (e.g. `registerCommand(...)`) could register a
      // command we cannot see statically.
      hasGap = true;
      notes.push(
        `line ${lineOf(sf, stmt)}: top-level statement ${stmt.expression.getText().slice(0, 60)} could register a command; cannot be determined statically`,
      );
      continue;
    }

    if (ts.isExportAssignment(stmt)) {
      // S3: `export default { ... }` / `export default <identifier>`.
      if (!stmt.isExportEquals) {
        const { inner } = unwrapAssertion(stmt.expression);
        if (ts.isObjectLiteralExpression(inner)) {
          const result = entriesFromCommandLiteral(
            inner,
            sf,
            bindings,
            sources,
            targetId,
            sourcePath,
            [],
            version,
            0,
          );
          entries.push(...result.entries);
          if (result.hasGap) hasGap = true;
          notes.push(...result.notes);
        } else if (ts.isIdentifier(inner)) {
          if (!commandVariables.has(inner.text) && !arrayVariables.has(inner.text)) {
            hasGap = true;
            notes.push(
              `line ${lineOf(sf, stmt)}: default export ${JSON.stringify(inner.text)} is not a statically known command literal; the command may be missed`,
            );
          }
          // Otherwise the variable declaration already emitted it.
        } else if (ts.isArrayLiteralExpression(inner)) {
          const result = entriesFromCommandArray(
            inner,
            sf,
            bindings,
            sources,
            targetId,
            sourcePath,
            version,
          );
          entries.push(...result.entries);
          if (result.hasGap) hasGap = true;
          notes.push(...result.notes);
        } else {
          hasGap = true;
          notes.push(
            `line ${lineOf(sf, stmt)}: default export is not a static command literal; the command may be missed`,
          );
        }
      }
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      // `export { X } from "./other"` / `export * from "./other"`.
      if (stmt.moduleSpecifier !== undefined) {
        const specifier = ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
        if (specifier === null || !isInCommandsDir(specifier, sourcePath)) {
          hasGap = true;
          notes.push(
            `line ${lineOf(sf, stmt)}: re-export from ${JSON.stringify(specifier)} points outside the scanned commands directory; commands it carries may be missed`,
          );
        }
        // Re-exports inside the directory are covered by parsing the
        // target file itself.
      }
      // Bare `export { X }` (no module specifier): X is a local binding;
      // if X is a command variable it was already emitted; if X is an
      // unknown local it may be a dynamically built command.
      if (stmt.moduleSpecifier === undefined && stmt.exportClause !== undefined) {
        if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            const local = el.propertyName?.text ?? el.name.text;
            if (
              !commandVariables.has(local) &&
              !arrayVariables.has(local) &&
              !bindings.has(local)
            ) {
              hasGap = true;
              notes.push(
                `line ${lineOf(sf, stmt)}: exported name ${JSON.stringify(local)} is not a statically known command literal; the command may be missed`,
              );
            }
          }
        }
      }
      continue;
    }

    // Import declarations, interfaces, type aliases, enums and other
    // declarations cannot register a command on their own: ignored.
  }

  // Emit the collected command variables and arrays.
  for (const literal of commandVariables.values()) {
    const result = entriesFromCommandLiteral(
      literal,
      sf,
      bindings,
      sources,
      targetId,
      sourcePath,
      [],
      version,
      0,
    );
    entries.push(...result.entries);
    if (result.hasGap) hasGap = true;
    notes.push(...result.notes);
  }
  for (const array of arrayVariables.values()) {
    const result = entriesFromCommandArray(
      array,
      sf,
      bindings,
      sources,
      targetId,
      sourcePath,
      version,
    );
    entries.push(...result.entries);
    if (result.hasGap) hasGap = true;
    notes.push(...result.notes);
  }

  return { entries, notes, hasGap };
}

/** Entries from an array literal of command object literals (S2). */
function entriesFromCommandArray(
  array: ts.ArrayLiteralExpression,
  sf: ts.SourceFile,
  bindings: Map<string, LocalBinding>,
  sources: Map<string, ts.Expression>,
  targetId: string,
  sourcePath: string,
  version: string | undefined,
): CommandLiteralResult {
  const entries: RegistryEntry[] = [];
  const notes: string[] = [];
  let hasGap = false;
  for (const el of array.elements) {
    const { inner } = unwrapAssertion(el);
    if (!ts.isObjectLiteralExpression(inner)) {
      hasGap = true;
      notes.push(
        `line ${lineOf(sf, el)}: command array contains a non-literal element; the command may be missed`,
      );
      continue;
    }
    const result = entriesFromCommandLiteral(
      inner,
      sf,
      bindings,
      sources,
      targetId,
      sourcePath,
      [],
      version,
      0,
    );
    entries.push(...result.entries);
    if (result.hasGap) hasGap = true;
    notes.push(...result.notes);
  }
  return { entries, hasGap, notes };
}

/**
 * True when a re-export module specifier resolves to a file inside the
 * commands directory (relative specifiers only; bare package imports are
 * outside by definition).
 */
function isInCommandsDir(specifier: string, fromSourcePath: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const fromDir = path.posix.dirname(fromSourcePath);
  const resolved = path.posix.normalize(path.posix.join(fromDir, specifier));
  const commandsDir = GEMINI_COMMANDS_DIR;
  return resolved === commandsDir || resolved.startsWith(`${commandsDir}/`);
}

const SKIP_DIRS = new Set(["__tests__", "node_modules", ".git"]);
const SKIP_FILE_SUFFIXES = [".test.ts", ".spec.ts", ".d.ts"];

/** Collect `.ts` files under a directory, recursively, sorted. */
async function collectTsFiles(
  dir: string,
): Promise<{ tsFiles: string[]; tsxFiles: string[] }> {
  const tsFiles: string[] = [];
  const tsxFiles: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const nested = await collectTsFiles(full);
      tsFiles.push(...nested.tsFiles);
      tsxFiles.push(...nested.tsxFiles);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".tsx")) {
      tsxFiles.push(full);
      continue;
    }
    if (!entry.name.endsWith(".ts")) continue;
    if (SKIP_FILE_SUFFIXES.some((s) => entry.name.endsWith(s))) continue;
    tsFiles.push(full);
  }
  return { tsFiles, tsxFiles };
}

/** Path of `file` relative to `root`, with forward slashes. */
function relativePosix(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join(path.posix.sep);
}

/**
 * Load a Gemini CLI slash-command registry from a configured source root.
 *
 * Reads `<sourceRoot>/packages/cli/src/ui/commands/` only. Never executes
 * anything: files are read as text and parsed as AST. Relative
 * `sourceRoot` values resolve against the current working directory.
 *
 * Completeness (fail-closed): `unknown` when there is no `sourceRoot`,
 * the commands directory is missing/unreadable, or no command was found
 * at all and no gap was recorded; `partial` when any gap was recorded
 * (including zero resolved commands with command-shaped evidence);
 * `complete` only when at least one command was found and every file
 * parsed cleanly with all fields statically resolved.
 */
export async function loadGeminiRegistry(
  target: TargetConfig,
  options: LoadGeminiOptions = {},
): Promise<CommandRegistry> {
  const targetId = target.id;

  if (target.sourceRoot === undefined || target.sourceRoot.length === 0) {
    return {
      schemaVersion: 1,
      targetId,
      completeness: "unknown",
      commands: [],
      sources: [
        {
          kind: "source-ast",
          detail:
            "no sourceRoot configured for the gemini adapter; cannot locate packages/cli/src/ui/commands",
        },
      ],
    };
  }

  const sourceRoot = path.resolve(target.sourceRoot);
  const commandsDir = path.join(sourceRoot, ...GEMINI_COMMANDS_DIR.split(path.posix.sep));

  let listing: { tsFiles: string[]; tsxFiles: string[] };
  try {
    const dirStat = await stat(commandsDir);
    if (!dirStat.isDirectory()) {
      throw new Error("not a directory");
    }
    listing = await collectTsFiles(commandsDir);
  } catch {
    return {
      schemaVersion: 1,
      targetId,
      completeness: "unknown",
      commands: [],
      sources: [
        {
          kind: "source-ast",
          path: GEMINI_COMMANDS_DIR,
          detail: `commands directory ${GEMINI_COMMANDS_DIR} is missing or unreadable under sourceRoot`,
        },
      ],
    };
  }

  const entries: RegistryEntry[] = [];
  const sources: RegistrySource[] = [];
  const notes: string[] = [];
  let hasGap = listing.tsxFiles.length > 0;
  for (const tsx of listing.tsxFiles) {
    notes.push(
      `${relativePosix(sourceRoot, tsx)} is a .tsx file and is not parsed; commands it defines may be missed`,
    );
  }

  for (const file of listing.tsFiles) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      hasGap = true;
      notes.push(
        `${relativePosix(sourceRoot, file)} could not be read; commands it defines may be missed`,
      );
      continue;
    }
    const sourcePath = relativePosix(sourceRoot, file);
    const parsed = parseGeminiSourceFile(text, sourcePath, targetId, options.version);
    entries.push(...parsed.entries);
    if (parsed.hasGap) {
      hasGap = true;
      for (const note of parsed.notes) {
        notes.push(`${sourcePath}: ${note}`);
      }
    }
    if (parsed.entries.length > 0 || parsed.hasGap) {
      const source: RegistrySource = { kind: "source-ast", path: sourcePath };
      if (parsed.notes.length > 0) {
        source.detail = parsed.notes.join("; ");
      }
      sources.push(source);
    }
  }

  // Duplicate slash paths from different files: merge aliases, fail
  // closed — at least one definition is not the one the CLI loads.
  const byKey = new Map<string, RegistryEntry>();
  const deduped: RegistryEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.kind}\0${entry.path.join("/")}`;
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, entry);
      deduped.push(entry);
      continue;
    }
    hasGap = true;
    notes.push(
      `duplicate slash command /${entry.path.join("/")} defined in both ${existing.sourcePath ?? "?"} and ${entry.sourcePath ?? "?"}; aliases merged and entry marked partial`,
    );
    for (const alias of entry.aliases) {
      if (!existing.aliases.includes(alias)) existing.aliases.push(alias);
    }
    existing.completeness = "partial";
  }

  deduped.sort((a, b) => {
    const ka = a.path.join("/");
    const kb = b.path.join("/");
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  let completeness: RegistryCompleteness;
  if (deduped.length === 0) {
    if (hasGap) {
      // Command-shaped evidence was seen but nothing could be resolved:
      // the registry is known to be incomplete, not merely unknown.
      completeness = "partial";
      notes.push(
        "commands were referenced in the scanned files but none could be statically resolved; the registry is incomplete",
      );
    } else {
      completeness = "unknown";
      notes.push(
        "no slash commands were found under packages/cli/src/ui/commands; the source layout may differ from the supported one",
      );
    }
  } else if (hasGap) {
    completeness = "partial";
  } else {
    completeness = "complete";
  }

  if (sources.length === 0) {
    sources.push({
      kind: "source-ast",
      path: GEMINI_COMMANDS_DIR,
      detail: notes.join("; ") || "commands directory scanned; no command definitions found",
    });
  } else if (notes.length > 0) {
    // Keep the gap notes discoverable at registry level too.
    sources.push({
      kind: "source-ast",
      path: GEMINI_COMMANDS_DIR,
      detail: notes.join("; "),
    });
  }

  const registry: CommandRegistry = {
    schemaVersion: 1,
    targetId,
    completeness,
    commands: deduped,
    sources,
  };
  if (options.version !== undefined) registry.version = options.version;
  return registry;
}
