/**
 * P043 T005 — registry normalizer tests.
 *
 * Covers `normalizeRegistry` (PROJECT_BOOK.md §5.3,
 * IMPLEMENTATION_PLAN.md §4.2). The key invariants:
 *
 * - options keep their scopePath — a parent option never leaks onto a
 *   child command;
 * - completeness is per target and per command scope: an incomplete
 *   fragment downgrades a "complete" claim, never the reverse;
 * - merging root help with per-subcommand help upgrades the subcommand
 *   entries to complete (aliases from the parent listing are additive,
 *   they do not contradict the subcommand snapshot);
 * - two complete sources that disagree, or a partial source that adds
 *   an option the complete source lacks, downgrade the entry to partial.
 */

import { describe, expect, it } from "vitest";
import type {
  CommandRegistry,
  RegistryEntry,
} from "../../../src/core/types.js";
import {
  parseHelpSnapshot,
  parsedHelpToRegistry,
} from "../../../src/registry/help-parser.js";
import {
  emptyRegistry,
  normalizeRegistry,
} from "../../../src/registry/normalize.js";

const ROOT_HELP = `Usage: gemini [options] [command]

Options:
  -h, --help            display help for command
  --debug               enable debug mode

Commands:
  config (cfg)          Manage configuration
  auth                  Authenticate
`;

const CONFIG_HELP = `Usage: gemini config [options] [command]

Options:
  --json                output as JSON
  --output <file>       write output to <file>

Commands:
  list                  List configuration values
  get                   Get a configuration value
`;

function entry(
  path: string[],
  opts: Partial<RegistryEntry> & {
    kind?: RegistryEntry["kind"];
    completeness?: RegistryEntry["completeness"];
  } = {},
): RegistryEntry {
  return {
    targetId: "gemini",
    kind: opts.kind ?? "cli-command",
    path,
    aliases: opts.aliases ?? [],
    options: opts.options ?? [],
    sourceKind: opts.sourceKind ?? "manifest",
    completeness: opts.completeness ?? "complete",
    ...(opts.version !== undefined ? { version: opts.version } : {}),
    ...(opts.sourcePath !== undefined
      ? { sourcePath: opts.sourcePath }
      : {}),
    ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
  };
}

function fragment(
  commands: RegistryEntry[],
  completeness: CommandRegistry["completeness"],
  sourceKind: CommandRegistry["sources"][number]["kind"] = "manifest",
  slashScopeCoverage?: CommandRegistry["slashScopeCoverage"],
): CommandRegistry {
  const f: CommandRegistry = {
    schemaVersion: 1,
    targetId: "gemini",
    completeness,
    commands,
    sources: [{ kind: sourceKind }],
  };
  if (slashScopeCoverage !== undefined) {
    f.slashScopeCoverage = slashScopeCoverage;
  }
  return f;
}

function findEntry(
  registry: CommandRegistry,
  path: string[],
): RegistryEntry | undefined {
  return registry.commands.find(
    (c) => c.path.join("/") === path.join("/"),
  );
}

describe("normalizeRegistry — merging help snapshots", () => {
  it("upgrades subcommand entries when per-subcommand help arrives", () => {
    const root = parsedHelpToRegistry(parseHelpSnapshot(ROOT_HELP), "gemini", {
      sourcePath: "fixtures/gemini-help.txt",
    });
    const config = parsedHelpToRegistry(
      parseHelpSnapshot(CONFIG_HELP),
      "gemini",
      { sourcePath: "fixtures/gemini-config-help.txt" },
    );
    const { registry, notes } = normalizeRegistry("gemini", [root, config], {
      completeness: "complete",
    });

    // Root is complete in both fragments.
    expect(findEntry(registry, [])?.completeness).toBe("complete");
    // config: parent listing contributed the alias, the subcommand
    // snapshot contributed the options — merged entry is complete.
    const configEntry = findEntry(registry, ["config"]);
    expect(configEntry?.completeness).toBe("complete");
    expect(configEntry?.aliases).toEqual(["cfg"]);
    expect(configEntry?.options).toEqual([
      { long: "json", scopePath: ["config"] },
      { long: "output", takesValue: true, scopePath: ["config"] },
    ]);
    // list/get are still only known from the config listing.
    expect(findEntry(registry, ["config", "list"])?.completeness).toBe(
      "partial",
    );
    expect(findEntry(registry, ["config", "get"])?.completeness).toBe(
      "partial",
    );
    // auth was only ever listed by the root snapshot.
    expect(findEntry(registry, ["auth"])?.completeness).toBe("partial");
    // ...so the registry as a whole cannot claim complete.
    expect(registry.completeness).toBe("partial");
    expect(notes.join(" ")).toMatch(/downgraded to partial/);
  });

  it("keeps every option pinned to its own scopePath (no flattening)", () => {
    const root = parsedHelpToRegistry(parseHelpSnapshot(ROOT_HELP), "gemini");
    const config = parsedHelpToRegistry(
      parseHelpSnapshot(CONFIG_HELP),
      "gemini",
    );
    const { registry } = normalizeRegistry("gemini", [root, config], {
      completeness: "partial",
    });
    const rootEntry = findEntry(registry, []);
    const configEntry = findEntry(registry, ["config"]);
    expect(rootEntry?.options.map((o) => o.long)).toEqual(["help", "debug"]);
    expect(configEntry?.options.map((o) => o.long)).toEqual([
      "json",
      "output",
    ]);
    expect(rootEntry?.options.some((o) => o.long === "json")).toBe(false);
    expect(configEntry?.options.some((o) => o.long === "debug")).toBe(false);
    expect(
      configEntry?.options.every((o) => o.scopePath.join("/") === "config"),
    ).toBe(true);
  });

  it("reaches complete when every scope has a complete snapshot", () => {
    const root = parsedHelpToRegistry(parseHelpSnapshot(ROOT_HELP), "gemini");
    const config = parsedHelpToRegistry(
      parseHelpSnapshot(CONFIG_HELP),
      "gemini",
    );
    // Leaf snapshots for every remaining partial scope.
    const auth = parsedHelpToRegistry(
      parseHelpSnapshot(`Usage: gemini auth [options]\n\nOptions:\n  --token <t>   auth token\n`),
      "gemini",
    );
    const list = parsedHelpToRegistry(
      parseHelpSnapshot(`Usage: gemini config list [options]\n\nOptions:\n  --json   output as JSON\n`),
      "gemini",
    );
    const get = parsedHelpToRegistry(
      parseHelpSnapshot(`Usage: gemini config get [options]\n\nOptions:\n  --json   output as JSON\n`),
      "gemini",
    );
    const { registry } = normalizeRegistry(
      "gemini",
      [root, config, auth, list, get],
      { completeness: "complete" },
    );
    expect(registry.completeness).toBe("complete");
    expect(
      registry.commands.every((c) => c.completeness === "complete"),
    ).toBe(true);
  });
});

describe("normalizeRegistry — completeness is only ever downgraded", () => {
  it("downgrades a declared complete when a fragment is partial", () => {
    const complete = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "complete",
    );
    const partial = fragment(
      [entry(["config"], { completeness: "partial" })],
      "partial",
      "help-snapshot",
    );
    const { registry, notes } = normalizeRegistry(
      "gemini",
      [complete, partial],
      { completeness: "complete" },
    );
    expect(registry.completeness).toBe("partial");
    expect(notes.join(" ")).toMatch(/downgraded to partial/);
  });

  it("downgrades a declared complete when a fragment is unknown", () => {
    const { registry } = normalizeRegistry(
      "gemini",
      [emptyRegistry("gemini")],
      { completeness: "complete" },
    );
    expect(registry.completeness).toBe("unknown");
  });

  it("never upgrades a partial declaration to complete", () => {
    const complete = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "complete",
    );
    const { registry } = normalizeRegistry("gemini", [complete], {
      completeness: "partial",
    });
    expect(registry.completeness).toBe("partial");
  });

  it("keeps the weakest claim when no contributor is complete", () => {
    const partial = fragment(
      [entry(["config"], { completeness: "partial" })],
      "partial",
      "help-snapshot",
    );
    const unknown = fragment(
      [entry(["config"], { completeness: "unknown" })],
      "unknown",
      "help-snapshot",
    );
    const { registry } = normalizeRegistry("gemini", [partial, unknown], {
      completeness: "partial",
    });
    expect(findEntry(registry, ["config"])?.completeness).toBe("unknown");
  });
});

describe("normalizeRegistry — conflicts fail closed", () => {
  it("downgrades an entry when two complete sources disagree on options", () => {
    const a = fragment(
      [
        entry([], {
          options: [
            { long: "help", scopePath: [] },
            { long: "debug", scopePath: [] },
          ],
        }),
      ],
      "complete",
    );
    const b = fragment(
      [
        entry([], {
          options: [{ long: "help", scopePath: [] }],
        }),
      ],
      "complete",
      "help-snapshot",
    );
    const { registry, notes } = normalizeRegistry("gemini", [a, b], {
      completeness: "complete",
    });
    expect(findEntry(registry, [])?.completeness).toBe("partial");
    expect(registry.completeness).toBe("partial");
    expect(notes.join(" ")).toMatch(/disagree/);
  });

  it("downgrades an entry when a partial source adds an option the complete source lacks", () => {
    const complete = fragment(
      [entry(["config"], { options: [{ long: "json", scopePath: ["config"] }] })],
      "complete",
    );
    const partial = fragment(
      [
        entry(["config"], {
          completeness: "partial",
          options: [
            { long: "json", scopePath: ["config"] },
            { long: "verbose", scopePath: ["config"] },
          ],
        }),
      ],
      "partial",
      "help-snapshot",
    );
    const { registry, notes } = normalizeRegistry(
      "gemini",
      [complete, partial],
      { completeness: "complete" },
    );
    const configEntry = findEntry(registry, ["config"]);
    expect(configEntry?.completeness).toBe("partial");
    expect(configEntry?.options.map((o) => o.long)).toEqual([
      "json",
      "verbose",
    ]);
    expect(registry.completeness).toBe("partial");
    expect(notes.join(" ")).toMatch(/verbose/);
  });

  it("keeps complete when a partial source only adds aliases", () => {
    const complete = fragment(
      [entry(["config"], { options: [{ long: "json", scopePath: ["config"] }] })],
      "complete",
    );
    const partial = fragment(
      [
        entry(["config"], {
          completeness: "partial",
          aliases: ["cfg"],
          options: [{ long: "json", scopePath: ["config"] }],
        }),
      ],
      "partial",
      "help-snapshot",
    );
    const { registry } = normalizeRegistry("gemini", [complete, partial], {
      completeness: "complete",
    });
    const configEntry = findEntry(registry, ["config"]);
    expect(configEntry?.completeness).toBe("complete");
    expect(configEntry?.aliases).toEqual(["cfg"]);
    expect(registry.completeness).toBe("complete");
  });
});

describe("normalizeRegistry — errors and bookkeeping", () => {
  it("throws on a fragment for another target", () => {
    const other = fragment([entry([])], "complete");
    other.targetId = "opencode";
    expect(() =>
      normalizeRegistry("gemini", [other], { completeness: "complete" }),
    ).toThrow(/targetId/);
  });

  it("throws on an option whose scopePath is not its entry's path", () => {
    const bad = fragment(
      [
        entry([], {
          options: [{ long: "json", scopePath: ["config"] }],
        }),
      ],
      "complete",
    );
    expect(() =>
      normalizeRegistry("gemini", [bad], { completeness: "complete" }),
    ).toThrow(/scopePath/);
  });

  it("throws when complete is claimed with no commands", () => {
    // A fragment that claims complete but lists nothing: the normalizer
    // must not let an empty "complete" registry through.
    const hollow = fragment([], "complete");
    expect(() =>
      normalizeRegistry("gemini", [hollow], { completeness: "complete" }),
    ).toThrow(/no commands/);
  });

  it("deduplicates identical sources and merges aliases", () => {
    const a = fragment(
      [entry(["config"], { aliases: ["cfg"] })],
      "complete",
    );
    const b = fragment(
      [entry(["config"], { aliases: ["cfg", "conf"] })],
      "complete",
      "help-snapshot",
    );
    // Same option set, different aliases: two complete sources disagree
    // on aliases, so the entry is partial — but aliases still union.
    const { registry } = normalizeRegistry("gemini", [a, b], {
      completeness: "complete",
    });
    expect(findEntry(registry, ["config"])?.aliases).toEqual([
      "cfg",
      "conf",
    ]);
    expect(registry.sources).toHaveLength(2);
  });

  it("carries the version from the options or the first fragment", () => {
    const withVersion = fragment([entry([])], "complete");
    withVersion.version = "2.0.0";
    const { registry } = normalizeRegistry("gemini", [withVersion], {
      completeness: "complete",
    });
    expect(registry.version).toBe("2.0.0");
    const { registry: overridden } = normalizeRegistry(
      "gemini",
      [withVersion],
      { completeness: "complete", version: "3.0.0" },
    );
    expect(overridden.version).toBe("3.0.0");
  });
});

describe("normalizeRegistry — FIX-T013-R01 coverage gaps", () => {
  it("downgrades when an opencode-style partial fragment has only complete entries", () => {
    // The adapter proves its own custom commands but not the built-ins
    // (`/init`, …): a coverage gap with no entry to close it.
    const adapter = fragment(
      [
        entry(["team", "review"], {
          kind: "slash-command",
          sourceKind: "opencode-config",
        }),
      ],
      "partial",
      "opencode-config",
    );
    const manifest = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "complete",
    );
    const { registry, notes } = normalizeRegistry(
      "gemini",
      [adapter, manifest],
      { completeness: "complete" },
    );
    expect(registry.completeness).toBe("partial");
    expect(notes.join(" ")).toMatch(/coverage gap/);
  });

  it("downgrades when a gemini-style partial fragment hides a zero-entry gap", () => {
    // One static command resolved; the dynamic command produced no
    // entry at all — the gap is invisible to entry-level merging.
    const adapter = fragment(
      [
        entry(["help"], {
          kind: "slash-command",
          sourceKind: "source-ast",
        }),
      ],
      "partial",
      "source-ast",
    );
    const manifest = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "complete",
    );
    const { registry } = normalizeRegistry("gemini", [adapter, manifest], {
      completeness: "complete",
    });
    expect(registry.completeness).toBe("partial");
  });

  it("does not exempt an adapter fragment even when its partial entry is closed", () => {
    // The partial entry itself is upgraded by the manifest, but the
    // adapter may still hide entries it never emitted — entry-level
    // closure is not a proof for adapters.
    const adapter = fragment(
      [
        entry(["x"], {
          kind: "slash-command",
          completeness: "partial",
          sourceKind: "source-ast",
        }),
      ],
      "partial",
      "source-ast",
    );
    const manifest = fragment(
      [
        entry(["x"], { kind: "slash-command" }),
        entry([], { options: [{ long: "help", scopePath: [] }] }),
      ],
      "complete",
    );
    const { registry } = normalizeRegistry("gemini", [adapter, manifest], {
      completeness: "complete",
    });
    expect(
      registry.commands.find((c) => c.path.join("/") === "x")
        ?.completeness,
    ).toBe("complete");
    expect(registry.completeness).toBe("partial");
  });

  it("does not exempt a partial manifest fragment either", () => {
    const partialManifest = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "partial",
    );
    const complete = fragment(
      [entry(["config"], { options: [{ long: "json", scopePath: ["config"] }] })],
      "complete",
    );
    const { registry } = normalizeRegistry(
      "gemini",
      [partialManifest, complete],
      { completeness: "complete" },
    );
    expect(registry.completeness).toBe("partial");
  });

  it("keeps a partial adapter fragment partial on its own (unchanged)", () => {
    const adapter = fragment(
      [
        entry(["team", "review"], {
          kind: "slash-command",
          sourceKind: "opencode-config",
        }),
      ],
      "partial",
      "opencode-config",
    );
    const { registry, notes } = normalizeRegistry("gemini", [adapter], {
      completeness: "partial",
    });
    expect(registry.completeness).toBe("partial");
    expect(notes.join(" ")).toMatch(/coverage gap/);
  });

  it("keeps a complete manifest complete on its own (unchanged)", () => {
    const manifest = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "complete",
    );
    const { registry } = normalizeRegistry("gemini", [manifest], {
      completeness: "complete",
    });
    expect(registry.completeness).toBe("complete");
  });

  it("exempts a help snapshot whose subcommand gaps are all closed", () => {
    const root = parsedHelpToRegistry(
      parseHelpSnapshot(
        `Usage: gemini [options] [command]\n\nOptions:\n  -h, --help            display help for command\n\nCommands:\n  config                Manage configuration\n`,
      ),
      "gemini",
    );
    const config = parsedHelpToRegistry(
      parseHelpSnapshot(
        `Usage: gemini config [options]\n\nOptions:\n  --json                output as JSON\n`,
      ),
      "gemini",
    );
    expect(root.completeness).toBe("partial");
    const { registry } = normalizeRegistry("gemini", [root, config], {
      completeness: "complete",
    });
    expect(registry.completeness).toBe("complete");
    expect(
      registry.commands.every((c) => c.completeness === "complete"),
    ).toBe(true);
  });

  it("does not exempt a help snapshot with an unparseable command line", () => {
    // The unparseable listing may hide a whole subcommand: no entry
    // exists to close that gap, so the registry stays partial even
    // though every emitted entry merges to complete.
    const root = parsedHelpToRegistry(
      parseHelpSnapshot(
        `Usage: gemini [options] [command]\n\nOptions:\n  -h, --help            display help for command\n\nCommands:\n  config                Manage configuration\n  123bad                Not a command\n`,
      ),
      "gemini",
    );
    const closer = fragment(
      [
        entry([], { options: [{ long: "help", scopePath: [] }] }),
        entry(["config"], {
          options: [{ long: "json", scopePath: ["config"] }],
        }),
      ],
      "complete",
      "help-snapshot",
    );
    const { registry } = normalizeRegistry("gemini", [root, closer], {
      completeness: "complete",
    });
    expect(
      registry.commands.every((c) => c.completeness === "complete"),
    ).toBe(true);
    expect(registry.completeness).toBe("partial");
  });

  it("does not exempt a help snapshot with no Usage line", () => {
    // The snapshot's scope itself is uncertain, so completing the
    // entries it claims does not prove its gap closed.
    const root = parsedHelpToRegistry(
      parseHelpSnapshot(
        `Options:\n  -h, --help            display help for command\n\nCommands:\n  config                Manage configuration\n`,
      ),
      "gemini",
    );
    const closer = fragment(
      [
        entry([], { options: [{ long: "help", scopePath: [] }] }),
        entry(["config"], {
          options: [{ long: "json", scopePath: ["config"] }],
        }),
      ],
      "complete",
      "help-snapshot",
    );
    const { registry } = normalizeRegistry("gemini", [root, closer], {
      completeness: "complete",
    });
    expect(registry.completeness).toBe("partial");
  });
});

describe("normalizeRegistry — FIX-R1 P1-R1-02 per-scope slash coverage", () => {
  it("keeps the custom scope complete while the overall registry stays partial (R-01 preserved)", () => {
    // The adapter's coverage gap (built-ins) is NOT closed by a
    // complete manifest — the overall claim still downgrades — but the
    // custom scope it proves stays complete on the merged registry.
    const adapter = fragment(
      [
        entry(["team", "review"], {
          kind: "slash-command",
          scope: "custom",
          sourceKind: "opencode-config",
        }),
      ],
      "partial",
      "opencode-config",
      {
        custom: "complete",
        builtin: "partial",
        knownBuiltinNames: ["init", "help"],
      },
    );
    const manifest = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "complete",
    );
    const { registry, notes } = normalizeRegistry(
      "gemini",
      [adapter, manifest],
      { completeness: "complete" },
    );
    expect(registry.completeness).toBe("partial");
    expect(notes.join(" ")).toMatch(/coverage gap/);
    expect(registry.slashScopeCoverage).toEqual({
      custom: "complete",
      builtin: "partial",
      knownBuiltinNames: ["help", "init"],
    });
    // The merged entry keeps its custom scope tag.
    expect(
      registry.commands.find((c) => c.path.join("/") === "team/review")
        ?.scope,
    ).toBe("custom");
  });

  it("keeps the scope tag when an unscoped manifest entry merges onto a scoped adapter entry", () => {
    const adapter = fragment(
      [
        entry(["team", "review"], {
          kind: "slash-command",
          scope: "custom",
          sourceKind: "opencode-config",
        }),
      ],
      "partial",
      "opencode-config",
      { custom: "complete", builtin: "partial" },
    );
    const manifest = fragment(
      [entry(["team", "review"], { kind: "slash-command" })],
      "complete",
    );
    const { registry } = normalizeRegistry("gemini", [adapter, manifest], {
      completeness: "complete",
    });
    expect(
      registry.commands.find((c) => c.path.join("/") === "team/review")
        ?.scope,
    ).toBe("custom");
    expect(registry.completeness).toBe("partial");
  });

  it("drops the scope tag and notes it when scoped contributors disagree", () => {
    const adapter = fragment(
      [
        entry(["x"], {
          kind: "slash-command",
          scope: "custom",
          sourceKind: "opencode-config",
        }),
      ],
      "partial",
      "opencode-config",
      { custom: "complete", builtin: "partial" },
    );
    const other = fragment(
      [entry(["x"], { kind: "slash-command", scope: "builtin" })],
      "partial",
      "manifest",
      { custom: "partial", builtin: "complete" },
    );
    const { registry, notes } = normalizeRegistry(
      "gemini",
      [adapter, other],
      { completeness: "partial" },
    );
    expect(
      registry.commands.find((c) => c.path.join("/") === "x")?.scope,
    ).toBeUndefined();
    expect(notes.join(" ")).toMatch(/conflicting slash scopes/);
    // Per-scope claims take the weakest declarant on each scope.
    expect(registry.slashScopeCoverage).toEqual({
      custom: "partial",
      builtin: "partial",
    });
  });

  it("unions known built-in names and takes the weakest claim per scope", () => {
    const a = fragment(
      [entry(["x"], { kind: "slash-command", scope: "custom" })],
      "partial",
      "opencode-config",
      {
        custom: "complete",
        builtin: "partial",
        knownBuiltinNames: ["init", "help"],
      },
    );
    const b = fragment(
      [entry(["y"], { kind: "slash-command", scope: "custom" })],
      "partial",
      "opencode-config",
      {
        custom: "partial",
        builtin: "unknown",
        knownBuiltinNames: ["help", "sessions"],
      },
    );
    const { registry } = normalizeRegistry("gemini", [a, b], {
      completeness: "partial",
    });
    expect(registry.slashScopeCoverage).toEqual({
      custom: "partial",
      builtin: "unknown",
      knownBuiltinNames: ["help", "init", "sessions"],
    });
  });

  it("carries no scope coverage when no fragment declares it", () => {
    const manifest = fragment(
      [entry([], { options: [{ long: "help", scopePath: [] }] })],
      "complete",
    );
    const { registry } = normalizeRegistry("gemini", [manifest], {
      completeness: "complete",
    });
    expect(registry.slashScopeCoverage).toBeUndefined();
    expect(registry.completeness).toBe("complete");
  });

  it("a help snapshot that supplements built-ins leaves scope coverage to the declaring fragment", () => {
    // A manifest that lists a built-in (/init) as an entry resolves
    // it by matching; scope coverage itself is untouched by fragments
    // that do not declare it.
    const adapter = fragment(
      [
        entry(["team", "review"], {
          kind: "slash-command",
          scope: "custom",
          sourceKind: "opencode-config",
        }),
      ],
      "partial",
      "opencode-config",
      {
        custom: "complete",
        builtin: "partial",
        knownBuiltinNames: ["init"],
      },
    );
    const manifest = fragment(
      [entry(["init"], { kind: "slash-command" })],
      "complete",
    );
    const { registry } = normalizeRegistry("gemini", [adapter, manifest], {
      completeness: "complete",
    });
    expect(registry.completeness).toBe("partial");
    expect(
      registry.commands.find((c) => c.path.join("/") === "init"),
    ).toBeDefined();
    expect(registry.slashScopeCoverage?.custom).toBe("complete");
  });
});

describe("emptyRegistry", () => {
  it("produces an unknown registry with nothing in it", () => {
    expect(emptyRegistry("gemini")).toEqual({
      schemaVersion: 1,
      targetId: "gemini",
      completeness: "unknown",
      commands: [],
      sources: [],
    });
  });
});
