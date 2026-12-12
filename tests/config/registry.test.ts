/**
 * P043 T002 — registry contract tests.
 *
 * Covers the `doccommandlint.registry/v1` contract (PROJECT_BOOK.md §5.3,
 * IMPLEMENTATION_PLAN.md §4.2). The key invariant under test: options keep
 * their `scopePath` — an option listed for one subcommand must never be
 * read as if it applied to every subcommand.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadRegistryFile,
  parseRegistry,
  type CommandRegistry,
} from "../../src/config/index.js";

/** Registry with two scoped entries: root option vs. subcommand option. */
function validRegistry(): CommandRegistry {
  return {
    schemaVersion: 1,
    targetId: "gemini",
    version: "1.2.3",
    completeness: "complete",
    commands: [
      {
        targetId: "gemini",
        kind: "cli-command",
        path: [],
        aliases: [],
        options: [
          { long: "help", short: "h", scopePath: [] },
          { long: "debug", scopePath: [] },
        ],
        sourceKind: "help-snapshot",
        completeness: "complete",
        sourcePath: "fixtures/gemini-help.txt",
      },
      {
        targetId: "gemini",
        kind: "cli-command",
        path: ["config", "list"],
        aliases: ["cfg"],
        options: [{ long: "json", scopePath: ["config", "list"] }],
        sourceKind: "help-snapshot",
        completeness: "complete",
        sourcePath: "fixtures/gemini-config-list-help.txt",
      },
      {
        targetId: "gemini",
        kind: "slash-command",
        path: ["shells"],
        aliases: ["bashes"],
        options: [],
        sourceKind: "source-ast",
        completeness: "complete",
        sourcePath: "packages/cli/src/ui/commands/shells.ts",
      },
    ],
    sources: [
      { kind: "help-snapshot", path: "fixtures/gemini-help.txt" },
      { kind: "source-ast", path: "packages/cli/src/ui/commands/" },
    ],
  };
}

describe("parseRegistry — legal registries", () => {
  it("accepts a complete registry", () => {
    expect(parseRegistry(validRegistry()).ok).toBe(true);
  });

  it("keeps each option pinned to its own scopePath (no flattening)", () => {
    const result = parseRegistry(validRegistry());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const root = result.value.commands.find((c) => c.path.length === 0);
    const sub = result.value.commands.find(
      (c) => c.path.join("/") === "config/list",
    );
    expect(root?.options.map((o) => o.long)).toEqual(["help", "debug"]);
    expect(sub?.options.map((o) => o.long)).toEqual(["json"]);
    // The subcommand's option must NOT appear on the root, and vice versa.
    expect(root?.options.some((o) => o.long === "json")).toBe(false);
    expect(sub?.options.some((o) => o.long === "debug")).toBe(false);
    expect(sub?.options[0].scopePath).toEqual(["config", "list"]);
  });

  it("accepts partial and unknown registries with no sources", () => {
    for (const completeness of ["partial", "unknown"] as const) {
      const registry = validRegistry();
      registry.completeness = completeness;
      registry.commands = [];
      registry.sources = [];
      expect(parseRegistry(registry).ok).toBe(true);
    }
  });

  it("accepts an entry without sourcePath (book §5.3: optional)", () => {
    const registry = validRegistry();
    delete registry.commands[0].sourcePath;
    expect(parseRegistry(registry).ok).toBe(true);
  });
});

describe("parseRegistry — illegal completeness", () => {
  it("rejects completeness 'full'", () => {
    const registry = validRegistry();
    (registry as unknown as Record<string, unknown>).completeness = "full";
    const result = parseRegistry(registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/completeness/);
    }
  });

  it("rejects completeness 'incomplete'", () => {
    const registry = validRegistry();
    (registry as unknown as Record<string, unknown>).completeness = "incomplete";
    expect(parseRegistry(registry).ok).toBe(false);
  });

  it("rejects an illegal per-entry completeness", () => {
    const registry = validRegistry();
    (registry.commands[0] as unknown as Record<string, unknown>).completeness = "done";
    expect(parseRegistry(registry).ok).toBe(false);
  });
});

describe("parseRegistry — entry shape", () => {
  it("rejects an option without scopePath", () => {
    const registry = validRegistry();
    const option = registry.commands[0].options[0] as unknown as Record<string, unknown>;
    delete option.scopePath;
    expect(parseRegistry(registry).ok).toBe(false);
  });

  it("rejects an entry without aliases", () => {
    const registry = validRegistry();
    delete (registry.commands[0] as unknown as Record<string, unknown>).aliases;
    expect(parseRegistry(registry).ok).toBe(false);
  });

  it("rejects an entry without options", () => {
    const registry = validRegistry();
    delete (registry.commands[0] as unknown as Record<string, unknown>).options;
    expect(parseRegistry(registry).ok).toBe(false);
  });

  it("rejects an unknown entry kind", () => {
    const registry = validRegistry();
    (registry.commands[0] as unknown as Record<string, unknown>).kind = "tui-command";
    expect(parseRegistry(registry).ok).toBe(false);
  });

  it("rejects an unknown sourceKind", () => {
    const registry = validRegistry();
    (registry.commands[0] as unknown as Record<string, unknown>).sourceKind = "web";
    expect(parseRegistry(registry).ok).toBe(false);
  });

  it("rejects a registry whose targetId is empty", () => {
    const registry = validRegistry();
    registry.targetId = "";
    expect(parseRegistry(registry).ok).toBe(false);
  });
});

describe("parseRegistry — 'complete' must be backed by evidence", () => {
  it("rejects a 'complete' registry with no sources", () => {
    const registry = validRegistry();
    registry.sources = [];
    const result = parseRegistry(registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/at least one source/);
    }
  });

  it("rejects a 'complete' registry with no commands", () => {
    const registry = validRegistry();
    registry.commands = [];
    const result = parseRegistry(registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/at least one command/);
    }
  });
});

describe("loadRegistryFile", () => {
  it("round-trips a registry file from disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-registry-"));
    const file = path.join(dir, "registry.json");
    await writeFile(file, JSON.stringify(validRegistry()), "utf8");
    const result = await loadRegistryFile(file);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.targetId).toBe("gemini");
      expect(result.value.commands).toHaveLength(3);
    }
  });

  it("reports an illegal completeness from disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-registry-"));
    const file = path.join(dir, "registry.json");
    const bad = validRegistry() as unknown as Record<string, unknown>;
    bad.completeness = "full";
    await writeFile(file, JSON.stringify(bad), "utf8");
    const result = await loadRegistryFile(file);
    expect(result.ok).toBe(false);
  });
});
