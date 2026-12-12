/**
 * P043 T005 — help snapshot parser tests.
 *
 * Covers `parseHelpSnapshot` and `parsedHelpToRegistry` (PROJECT_BOOK.md
 * §3.2/§5.3). The key invariant: an incompletely parsed help snapshot is
 * never reported as `complete`, and options are pinned to the snapshot's
 * own command scope.
 */

import { describe, expect, it } from "vitest";
import {
  parseHelpSnapshot,
  parsedHelpToRegistry,
} from "../../../src/registry/help-parser.js";

/** Root help of a synthetic CLI: options + two subcommands. */
const ROOT_HELP = `Usage: gemini [options] [command]

Options:
  -h, --help            display help for command
  --debug               enable debug mode

Commands:
  config (cfg)          Manage configuration
  auth                  Authenticate
`;

/** Subcommand help: options + leaf subcommands. */
const CONFIG_HELP = `Usage: gemini config [options] [command]

Options:
  --json                output as JSON
  --output <file>       write output to <file>

Commands:
  list                  List configuration values
  get                   Get a configuration value
`;

/** Leaf command help: no Commands section at all. */
const LEAF_HELP = `Usage: gemini config list [options]

Options:
  --json                output as JSON
  -v, --verbose         verbose output
`;

describe("parseHelpSnapshot — complete snapshots", () => {
  it("parses root options, commands and aliases", () => {
    const parsed = parseHelpSnapshot(ROOT_HELP);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.notes).toEqual([]);
    expect(parsed.commandPath).toEqual([]);
    expect(parsed.executable).toBe("gemini");
    expect(parsed.options).toEqual([
      { long: "help", short: "h" },
      { long: "debug" },
    ]);
    expect(parsed.commands).toEqual([
      { name: "config", aliases: ["cfg"], description: "Manage configuration" },
      { name: "auth", aliases: [], description: "Authenticate" },
    ]);
  });

  it("derives the command path from the Usage line", () => {
    const parsed = parseHelpSnapshot(CONFIG_HELP);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.commandPath).toEqual(["config"]);
    expect(parsed.options).toEqual([
      { long: "json" },
      { long: "output", takesValue: true },
    ]);
    expect(parsed.commands.map((c) => c.name)).toEqual(["list", "get"]);
  });

  it("parses a leaf help with no Commands section as complete", () => {
    const parsed = parseHelpSnapshot(LEAF_HELP);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.commandPath).toEqual(["config", "list"]);
    expect(parsed.commands).toEqual([]);
    expect(parsed.options).toEqual([
      { long: "json" },
      { long: "verbose", short: "v" },
    ]);
  });

  it("parses --flag=value and --flag [value] as value-taking", () => {
    const parsed = parseHelpSnapshot(`Usage: tool [options]

Options:
  --format=json         output format
  --output [file]       optional output file
  --count <n>           repeat count
`);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.options).toEqual([
      { long: "format", takesValue: true },
      { long: "output", takesValue: true },
      { long: "count", takesValue: true },
    ]);
  });

  it("parses short-only options and pipe aliases", () => {
    const parsed = parseHelpSnapshot(`Usage: tool [options] [command]

Options:
  -q                    quiet mode

Commands:
  run|r                 Run the thing
`);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.options).toEqual([{ short: "q" }]);
    expect(parsed.commands).toEqual([
      { name: "run", aliases: ["r"], description: "Run the thing" },
    ]);
  });

  it("uses the caller-provided commandPath when there is no Usage line", () => {
    const parsed = parseHelpSnapshot(
      `Options:\n  --json                output as JSON\n`,
      { commandPath: ["config"] },
    );
    expect(parsed.commandPath).toEqual(["config"]);
    // No Usage line means the scope cannot be confirmed from the text.
    expect(parsed.completeness).toBe("partial");
    expect(parsed.notes.join(" ")).toMatch(/Usage/);
  });

  it("tolerates wrapped descriptions without marking partial", () => {
    const parsed = parseHelpSnapshot(`Usage: tool [options]

Options:
  --output <file>       write output to a file; the file is created
                        if it does not exist yet
  --json                output as JSON
`);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.options).toEqual([
      { long: "output", takesValue: true },
      { long: "json" },
    ]);
  });

  it("does not mistake a colon inside a description for a heading", () => {
    const parsed = parseHelpSnapshot(`Usage: tool [options] [command]

Commands:
  list                  List: all items
  get                   Get: one item
`);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.commands.map((c) => c.name)).toEqual(["list", "get"]);
  });

  it("accepts case-insensitive headings and a Global Options section", () => {
    const parsed = parseHelpSnapshot(`USAGE: tool [options]

GLOBAL OPTIONS:
  --verbose             verbose output
`);
    expect(parsed.completeness).toBe("complete");
    expect(parsed.options).toEqual([{ long: "verbose" }]);
  });
});

describe("parseHelpSnapshot — incomplete input is never complete", () => {
  it("reports an empty snapshot as unknown", () => {
    const parsed = parseHelpSnapshot("   \n\n");
    expect(parsed.completeness).toBe("unknown");
    expect(parsed.options).toEqual([]);
    expect(parsed.commands).toEqual([]);
    expect(parsed.notes.join(" ")).toMatch(/empty/);
  });

  it("reports an error message as unknown, not as help", () => {
    const parsed = parseHelpSnapshot("error: unknown command 'cfg'\n");
    expect(parsed.completeness).toBe("unknown");
    expect(parsed.notes.join(" ")).toMatch(/error message/);
  });

  it("reports text with no recognizable sections as unknown", () => {
    const parsed = parseHelpSnapshot("hello world\njust some prose\n");
    expect(parsed.completeness).toBe("unknown");
    expect(parsed.notes.join(" ")).toMatch(/no recognizable help sections/);
  });

  it("reports a snapshot without a Usage line as partial", () => {
    const parsed = parseHelpSnapshot(
      `Options:\n  --json                output as JSON\n`,
    );
    expect(parsed.completeness).toBe("partial");
    expect(parsed.options).toEqual([{ long: "json" }]);
  });

  it("reports an unparseable option line as partial", () => {
    const parsed = parseHelpSnapshot(`Usage: tool [options]

Options:
  --json                output as JSON
  -abc                  combined short flags are not supported
`);
    expect(parsed.completeness).toBe("partial");
    expect(parsed.options).toEqual([{ long: "json" }]);
    expect(parsed.notes.join(" ")).toMatch(/line 5/);
  });

  it("reports an unparseable command line as partial", () => {
    const parsed = parseHelpSnapshot(`Usage: tool [options] [command]

Commands:
  list                  List things
  123bad                not a valid command name
`);
    expect(parsed.completeness).toBe("partial");
    expect(parsed.commands.map((c) => c.name)).toEqual(["list"]);
    expect(parsed.notes.join(" ")).toMatch(/line 5/);
  });
});

describe("parsedHelpToRegistry", () => {
  it("pins root options to the root scope and marks listed subcommands partial", () => {
    const registry = parsedHelpToRegistry(parseHelpSnapshot(ROOT_HELP), "gemini", {
      sourcePath: "fixtures/gemini-help.txt",
    });
    // A root snapshot lists subcommands but not their options.
    expect(registry.completeness).toBe("partial");
    expect(registry.targetId).toBe("gemini");
    expect(registry.sources).toEqual([
      { kind: "help-snapshot", path: "fixtures/gemini-help.txt" },
    ]);

    const root = registry.commands.find((c) => c.path.length === 0);
    expect(root?.completeness).toBe("complete");
    expect(root?.options).toEqual([
      { long: "help", short: "h", scopePath: [] },
      { long: "debug", scopePath: [] },
    ]);

    const config = registry.commands.find(
      (c) => c.path.join("/") === "config",
    );
    expect(config?.aliases).toEqual(["cfg"]);
    // Existence known, options unknown — must NOT be complete.
    expect(config?.completeness).toBe("partial");
    expect(config?.options).toEqual([]);
    // The root's --debug must not leak onto the subcommand.
    expect(
      registry.commands.some((c) =>
        c.options.some((o) => o.long === "debug" && c.path.length > 0),
      ),
    ).toBe(false);
  });

  it("produces a complete registry for a leaf snapshot", () => {
    const registry = parsedHelpToRegistry(parseHelpSnapshot(LEAF_HELP), "gemini");
    expect(registry.completeness).toBe("complete");
    expect(registry.commands).toHaveLength(1);
    expect(registry.commands[0].path).toEqual(["config", "list"]);
    expect(registry.commands[0].completeness).toBe("complete");
    expect(registry.commands[0].options).toEqual([
      { long: "json", scopePath: ["config", "list"] },
      { long: "verbose", short: "v", scopePath: ["config", "list"] },
    ]);
  });

  it("contributes no entries for an unknown parse", () => {
    const registry = parsedHelpToRegistry(parseHelpSnapshot(""), "gemini");
    expect(registry.completeness).toBe("unknown");
    expect(registry.commands).toEqual([]);
    expect(registry.sources).toHaveLength(1);
  });

  it("records parse notes in the source detail", () => {
    const registry = parsedHelpToRegistry(
      parseHelpSnapshot(`Options:\n  --json                output as JSON\n`),
      "gemini",
    );
    expect(registry.completeness).toBe("partial");
    expect(registry.sources[0].detail).toMatch(/Usage/);
  });
});
