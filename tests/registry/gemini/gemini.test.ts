/**
 * P043 T006 — Gemini CLI adapter tests.
 *
 * Covers `loadGeminiRegistry` and `parseGeminiSourceFile` (PROJECT_BOOK.md
 * §3.3, §5.3; IMPLEMENTATION_PLAN.md §5 T006). Every fixture is synthetic,
 * written for this task: small invented `SlashCommand`-shaped object
 * literals in a temporary `packages/cli/src/ui/commands/` tree. No Gemini
 * upstream source is downloaded or copied.
 *
 * The key invariants:
 *
 * - supported static shapes (typed object literal, command array,
 *   default export, nested `subCommands`) parse repeatably to
 *   `slash-command` entries with `name` and `altNames`;
 * - anything dynamic or unparseable downgrades the registry to `partial`
 *   instead of pretending to be `complete`;
 * - a missing source root / commands directory, or zero commands found,
 *   yields `unknown`;
 * - fixture files are only ever parsed as AST — a command whose `action`
 *   would throw if called must still load fine.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TargetConfig } from "../../../src/core/types.js";
import {
  GEMINI_COMMANDS_DIR,
  loadGeminiRegistry,
  parseGeminiSourceFile,
} from "../../../src/registry/adapters/gemini.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

/**
 * Create a synthetic Gemini source root with the given files under
 * `packages/cli/src/ui/commands/`. Keys are paths relative to the
 * commands directory.
 */
async function writeGeminiRoot(
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "dcl-gemini-"));
  roots.push(root);
  const commandsDir = path.join(root, ...GEMINI_COMMANDS_DIR.split("/"));
  await mkdir(commandsDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(commandsDir, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return root;
}

function target(sourceRoot?: string): TargetConfig {
  const t: TargetConfig = {
    id: "gemini",
    executable: "gemini",
    adapter: "gemini",
  };
  if (sourceRoot !== undefined) t.sourceRoot = sourceRoot;
  return t;
}

/** Slash-command entries only, as [path, aliases] pairs, in order. */
function slashPairs(registry: { commands: Array<{ path: string[]; aliases: string[] }> }) {
  return registry.commands.map((c) => [c.path.join("/"), [...c.aliases]]);
}

describe("loadGeminiRegistry — supported static shapes", () => {
  it("parses a typed const object literal with name and altNames", async () => {
    const root = await writeGeminiRoot({
      "helpCommand.ts": `
        export const helpCommand: SlashCommand = {
          name: "help",
          altNames: ["?"],
          description: "Show help",
          action: async () => {},
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(registry.targetId).toBe("gemini");
    expect(slashPairs(registry)).toEqual([["help", ["?"]]]);
    const [entry] = registry.commands;
    expect(entry.kind).toBe("slash-command");
    expect(entry.sourceKind).toBe("source-ast");
    expect(entry.options).toEqual([]);
    expect(entry.completeness).toBe("complete");
    expect(entry.sourcePath).toBe(`${GEMINI_COMMANDS_DIR}/helpCommand.ts`);
  });

  it("accepts `as SlashCommand` and `satisfies SlashCommand` spellings", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `export const a = { name: "clear", altNames: [] } as SlashCommand;`,
      "b.ts": `export const b = { name: "stats", altNames: ["st"] } satisfies SlashCommand;`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([
      ["clear", []],
      ["stats", ["st"]],
    ]);
  });

  it("parses a SlashCommand[] array into one entry per element", async () => {
    const root = await writeGeminiRoot({
      "commands.ts": `
        export const BUILTIN_COMMANDS: SlashCommand[] = [
          { name: "about", altNames: [] },
          { name: "memory", altNames: ["mem"], description: "Memory" },
        ];
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([
      ["about", []],
      ["memory", ["mem"]],
    ]);
  });

  it("parses a default-exported object literal", async () => {
    const root = await writeGeminiRoot({
      "clearCommand.ts": `
        export default {
          name: "clear",
          altNames: ["cls"],
          action: async () => {},
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([["clear", ["cls"]]]);
  });

  it("resolves name/altNames bound to local const string bindings", async () => {
    const root = await writeGeminiRoot({
      "named.ts": `
        const CMD_NAME = "restore";
        const CMD_ALIASES = ["rs", "r"];
        export const restoreCommand: SlashCommand = {
          name: CMD_NAME,
          altNames: CMD_ALIASES,
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([["restore", ["rs", "r"]]]);
  });

  it("accepts the `aliases` property spelling as a fallback", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `export const a: SlashCommand = { name: "docs", aliases: ["d"] };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([["docs", ["d"]]]);
  });

  it("expands nested subCommands into parent/child paths", async () => {
    const root = await writeGeminiRoot({
      "memoryCommand.ts": `
        export const memoryCommand: SlashCommand = {
          name: "memory",
          altNames: ["mem"],
          subCommands: [
            { name: "add", altNames: [] },
            { name: "show", altNames: ["list"] },
          ],
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([
      ["memory", ["mem"]],
      ["memory/add", []],
      ["memory/show", ["list"]],
    ]);
  });

  it("resolves a spread of a locally defined object literal", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `
        const shared = { altNames: ["h"] };
        export const helpCommand: SlashCommand = {
          name: "help",
          ...shared,
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([["help", ["h"]]]);
  });

  it("finds commands in nested subdirectories and sorts entries by path", async () => {
    const root = await writeGeminiRoot({
      "zeta.ts": `export const z: SlashCommand = { name: "zeta" };`,
      "sub/alpha.ts": `export const a: SlashCommand = { name: "alpha" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([
      ["alpha", []],
      ["zeta", []],
    ]);
  });

  it("is deterministic: two loads of the same tree are identical", async () => {
    const root = await writeGeminiRoot({
      "b.ts": `export const b: SlashCommand = { name: "b", altNames: ["bee"] };`,
      "a.ts": `export const a: SlashCommand = { name: "a" };`,
    });
    const first = await loadGeminiRegistry(target(root));
    const second = await loadGeminiRegistry(target(root));
    expect(second).toEqual(first);
  });

  it("ignores helper files with no command definitions", async () => {
    const root = await writeGeminiRoot({
      "types.ts": `
        export interface CommandContext { sessionId: string; }
        export type Handler = (ctx: CommandContext) => Promise<void>;
      `,
      "helpCommand.ts": `export const h: SlashCommand = { name: "help" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([["help", []]]);
  });
});

describe("loadGeminiRegistry — fail-closed completeness", () => {
  it("marks partial when a name is a dynamic expression", async () => {
    const root = await writeGeminiRoot({
      "dynamic.ts": `
        export const dyn: SlashCommand = {
          name: computeName(),
          altNames: [],
        };
      `,
      "helpCommand.ts": `export const h: SlashCommand = { name: "help" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    // The dynamic command is not emitted; the static one still is.
    expect(slashPairs(registry)).toEqual([["help", []]]);
    expect(registry.sources.some((s) => (s.detail ?? "").includes("name"))).toBe(true);
  });

  it("marks the entry partial when altNames are dynamic, keeping static aliases", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `
        export const a: SlashCommand = {
          name: "docs",
          altNames: getAliases(),
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(registry.commands).toHaveLength(1);
    expect(registry.commands[0].completeness).toBe("partial");
    expect(registry.commands[0].path).toEqual(["docs"]);
  });

  it("marks partial when subCommands are not a static array", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `
        export const a: SlashCommand = {
          name: "memory",
          subCommands: loadChildren(),
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(registry.commands[0].completeness).toBe("partial");
    expect(registry.commands[0].path).toEqual(["memory"]);
  });

  it("marks partial on a top-level registration call", async () => {
    const root = await writeGeminiRoot({
      "registry.ts": `
        import { helpCommand } from "./helpCommand.js";
        registerCommand(helpCommand);
      `,
      "helpCommand.ts": `export const helpCommand: SlashCommand = { name: "help" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(slashPairs(registry)).toEqual([["help", []]]);
  });

  it("marks partial when a typed command is built by a call", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `export const a: SlashCommand = makeCommand("docs", ["d"]);`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(registry.commands).toEqual([]);
  });

  it("marks partial when a function returns SlashCommand (a factory)", async () => {
    const root = await writeGeminiRoot({
      "factory.ts": `
        export function makeHelp(): SlashCommand {
          return { name: "help" };
        }
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(registry.commands).toEqual([]);
  });

  it("marks partial on a re-export pointing outside the commands directory", async () => {
    const root = await writeGeminiRoot({
      "index.ts": `export { hiddenCommand } from "../hidden.js";`,
      "helpCommand.ts": `export const h: SlashCommand = { name: "help" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(slashPairs(registry)).toEqual([["help", []]]);
  });

  it("marks partial on a syntax error instead of throwing", async () => {
    const root = await writeGeminiRoot({
      "broken.ts": `export const broken: SlashCommand = { name: "broken", ;`,
      "helpCommand.ts": `export const h: SlashCommand = { name: "help" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(slashPairs(registry)).toEqual([["help", []]]);
  });

  it("marks partial on a spread of an unknown value", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `
        export const a: SlashCommand = {
          name: "docs",
          ...externalDefaults,
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(registry.commands[0].completeness).toBe("partial");
    expect(registry.commands[0].path).toEqual(["docs"]);
  });

  it("merges duplicate slash paths from two files and marks the entry partial", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `export const a: SlashCommand = { name: "help", altNames: ["?"] };`,
      "b.ts": `export const b: SlashCommand = { name: "help", altNames: ["h"] };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(registry.commands).toHaveLength(1);
    expect(registry.commands[0].path).toEqual(["help"]);
    expect([...registry.commands[0].aliases].sort()).toEqual(["?", "h"]);
    expect(registry.commands[0].completeness).toBe("partial");
  });

  it("marks partial when a .tsx file sits in the commands directory", async () => {
    const root = await writeGeminiRoot({
      "helpCommand.ts": `export const h: SlashCommand = { name: "help" };`,
      "extra.tsx": `export const x = { name: "extra" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(slashPairs(registry)).toEqual([["help", []]]);
  });

  it("ignores *.test.ts files (they are not command definitions)", async () => {
    const root = await writeGeminiRoot({
      "helpCommand.ts": `export const h: SlashCommand = { name: "help" };`,
      "helpCommand.test.ts": `
        import { helpCommand } from "./helpCommand.js";
        test("fake", () => { expect(helpCommand.name).toBe("help"); });
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([["help", []]]);
  });

  it("does not emit an entry for an empty-string name", async () => {
    const root = await writeGeminiRoot({
      "a.ts": `export const a: SlashCommand = { name: "" };`,
      "helpCommand.ts": `export const h: SlashCommand = { name: "help" };`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    expect(slashPairs(registry)).toEqual([["help", []]]);
  });
});

describe("loadGeminiRegistry — unknown registries", () => {
  it("returns unknown when no sourceRoot is configured", async () => {
    const registry = await loadGeminiRegistry(target(undefined));
    expect(registry.completeness).toBe("unknown");
    expect(registry.commands).toEqual([]);
    expect(registry.sources).toHaveLength(1);
  });

  it("returns unknown when the commands directory is missing", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "dcl-gemini-empty-"));
    roots.push(root);
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("unknown");
    expect(registry.commands).toEqual([]);
    expect(registry.sources[0].path).toBe(GEMINI_COMMANDS_DIR);
  });

  it("returns unknown when the commands directory holds no commands", async () => {
    const root = await writeGeminiRoot({
      "types.ts": `export interface Ctx { id: string; }`,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("unknown");
    expect(registry.commands).toEqual([]);
  });

  it("returns unknown when the source root does not exist", async () => {
    const registry = await loadGeminiRegistry(
      target(path.join(tmpdir(), "dcl-gemini-does-not-exist")),
    );
    expect(registry.completeness).toBe("unknown");
    expect(registry.commands).toEqual([]);
  });
});

describe("loadGeminiRegistry — never executes fixture code", () => {
  it("parses a command whose action would throw if called", async () => {
    const root = await writeGeminiRoot({
      "boom.ts": `
        export const boom: SlashCommand = {
          name: "boom",
          action: async () => {
            throw new Error("must never run");
            process.exit(1);
          },
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(slashPairs(registry)).toEqual([["boom", []]]);
  });
});

describe("parseGeminiSourceFile — pure parser", () => {
  it("reports a syntax error as a gap without throwing", () => {
    const parsed = parseGeminiSourceFile(
      `export const x: SlashCommand = { name: `,
      "broken.ts",
      "gemini",
    );
    expect(parsed.hasGap).toBe(true);
    expect(parsed.entries).toEqual([]);
    expect(parsed.notes.length).toBeGreaterThan(0);
  });

  it("parses a single file with no gaps", () => {
    const parsed = parseGeminiSourceFile(
      `export const h: SlashCommand = { name: "help", altNames: ["?"] };`,
      "helpCommand.ts",
      "gemini",
    );
    expect(parsed.hasGap).toBe(false);
    expect(parsed.notes).toEqual([]);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].path).toEqual(["help"]);
  });
});
