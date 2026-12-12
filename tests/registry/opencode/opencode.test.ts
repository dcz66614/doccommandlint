/**
 * P043 T007 — OpenCode adapter tests.
 *
 * Covers `src/registry/adapters/opencode.ts` (PROJECT_BOOK.md §1.5, §3.3;
 * IMPLEMENTATION_PLAN.md §5 T007). All fixtures are synthetic: command
 * files and configs are invented for this test suite, and no OpenCode
 * upstream code or repository is read.
 *
 * Key invariants:
 * - project-level custom commands are statically discoverable from
 *   `.opencode/commands/<nested>.md` filenames/nested paths and from
 *   `opencode.json`/`opencode.jsonc` `commands`;
 * - the registry is always `partial` (built-in TUI commands are not
 *   recoverable from the project tree) and says so explicitly;
 * - same-name overrides keep exactly one entry with the winner's
 *   `sourcePath`, and the shadowed source is recorded;
 * - `!` shell blocks are text only: the adapter never reads `.md`
 *   contents, never spawns, never executes anything;
 * - nothing outside the project root is read (no global user config,
 *   no symlinked escape).
 */

import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseRegistry } from "../../../src/config/load.js";
import {
  OPENCODE_BUILTIN_COVERAGE_PIN,
  OPENCODE_BUILTIN_NAMES_BY_SURFACE,
  OPENCODE_REMOVED_BUILTIN_NAMES,
} from "../../../src/registry/adapters/opencode-builtins.js";
import {
  OPENCODE_KNOWN_BUILTIN_NAMES,
  commandPathFromCommandFile,
  loadOpenCodeRegistry,
  parseOpenCodeCommandsConfig,
  scanOpenCodeRegistry,
} from "../../../src/registry/adapters/opencode.js";

const SAMPLE_PROJECT = fileURLToPath(
  new URL("./fixtures/sample-project", import.meta.url),
);

/** Create a temp project root populated with `relPath -> contents`. */
async function makeProject(
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dcl-opencode-"));
  for (const [rel, contents] of Object.entries(files)) {
    const abs = join(root, rel);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, contents, "utf8");
  }
  return root;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("loadOpenCodeRegistry — static sample-project fixture", () => {
  it("discovers nested .md commands and JSONC commands; JSONC wins a collision", async () => {
    const registry = await loadOpenCodeRegistry(SAMPLE_PROJECT);
    expect(registry.schemaVersion).toBe(1);
    expect(registry.targetId).toBe("opencode");
    // Built-ins are not covered by this adapter: never complete.
    expect(registry.completeness).toBe("partial");

    const byName = new Map(
      registry.commands.map((c) => [c.path.join("/"), c]),
    );
    expect([...byName.keys()].sort()).toEqual([
      "deploy",
      "review",
      "team/plan",
      "team/review",
    ]);
    for (const entry of registry.commands) {
      expect(entry.kind).toBe("slash-command");
      expect(entry.aliases).toEqual([]);
      expect(entry.options).toEqual([]);
      expect(entry.sourceKind).toBe("opencode-config");
      // Each entry's own data is fully determined.
      expect(entry.completeness).toBe("complete");
    }
    // JSONC wins the /review collision; the .md file is shadowed.
    expect(byName.get("review")?.sourcePath).toBe("opencode.jsonc");
    expect(byName.get("deploy")?.sourcePath).toBe("opencode.jsonc");
    expect(byName.get("team/review")?.sourcePath).toBe(
      ".opencode/commands/team/review.md",
    );
    expect(byName.get("team/plan")?.sourcePath).toBe(
      ".opencode/commands/team/plan.md",
    );

    // The override and the built-in caveat are recorded, not silent.
    const details = registry.sources
      .map((s) => s.detail ?? "")
      .join("\n");
    expect(details).toMatch(/overridden by opencode\.jsonc/);
    expect(details).toMatch(/Built-in OpenCode commands are not covered/);
    expect(registry.sources.some((s) => s.path === undefined)).toBe(true);

    // The fragment conforms to the frozen registry contract.
    expect(parseRegistry(registry).ok).toBe(true);
  });

  it("the fixture .md shell block was never executed", async () => {
    // The sample review.md contains a `!` shell block. The adapter
    // never reads .md contents, so nothing in it can run; assert the
    // file is still exactly the fixture (i.e. no side effect happened
    // to it) and the registry still discovered the command.
    const registry = await loadOpenCodeRegistry(SAMPLE_PROJECT);
    expect(
      registry.commands.some((c) => c.path.join("/") === "team/review"),
    ).toBe(true);
    const text = await readFile(
      join(SAMPLE_PROJECT, ".opencode/commands/review.md"),
      "utf8",
    );
    expect(text).toContain("echo this must never run");
  });
});

describe("scanOpenCodeRegistry — markdown discovery", () => {
  it("maps nested paths to slash names and skips hidden/non-md/invalid files", async () => {
    const root = await makeProject({
      ".opencode/commands/review.md": "Review $ARGUMENTS.",
      ".opencode/commands/team/plan.md": "Plan $ARGUMENTS.",
      ".opencode/commands/team/deep/nested.md": "Nested $ARGUMENTS.",
      ".opencode/commands/.hidden.md": "Hidden.",
      ".opencode/commands/notes.txt": "Not a command.",
      ".opencode/commands/bad name.md": "Invalid segment.",
      ".opencode/commands/UPPER.md": "Uppercase is a valid segment.",
    });
    try {
      const { registry, notes } = await scanOpenCodeRegistry(root);
      expect(registry.completeness).toBe("partial");
      expect(
        registry.commands.map((c) => c.path.join("/")).sort(),
      ).toEqual(["UPPER", "review", "team/deep/nested", "team/plan"]);
      expect(registry.commands).toHaveLength(4);
      expect(notes.join("\n")).toMatch(/invalid command name segment "bad name"/);
      expect(
        registry.commands.some((c) => c.path.join("/") === "bad name"),
      ).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("discovers the legacy singular command/ dir at lower priority", async () => {
    const root = await makeProject({
      ".opencode/command/legacy.md": "Legacy $ARGUMENTS.",
      ".opencode/commands/legacy.md": "Current $ARGUMENTS.",
      ".opencode/command/only-legacy.md": "Only legacy $ARGUMENTS.",
    });
    try {
      const { registry } = await scanOpenCodeRegistry(root);
      const byName = new Map(
        registry.commands.map((c) => [c.path.join("/"), c]),
      );
      expect(byName.get("legacy")?.sourcePath).toBe(
        ".opencode/commands/legacy.md",
      );
      expect(byName.get("only-legacy")?.sourcePath).toBe(
        ".opencode/command/only-legacy.md",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never executes a `!` shell block in a command file", async () => {
    const root = await makeProject({
      ".opencode/commands/boom.md":
        "Do it:\n\n!`touch SENTINEL`\n",
    });
    const sentinel = join(root, "SENTINEL");
    try {
      const { registry } = await scanOpenCodeRegistry(root);
      expect(
        registry.commands.map((c) => c.path.join("/")),
      ).toEqual(["boom"]);
      expect(await pathExists(sentinel)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not follow symlinks out of the project", async () => {
    const root = await makeProject({
      ".opencode/commands/local.md": "Local $ARGUMENTS.",
    });
    const outside = await mkdtemp(join(tmpdir(), "dcl-opencode-outside-"));
    try {
      await writeFile(join(outside, "escaped.md"), "Escaped $ARGUMENTS.");
      await symlink(outside, join(root, ".opencode/commands/linked"));
      const { registry, notes } = await scanOpenCodeRegistry(root);
      expect(
        registry.commands.map((c) => c.path.join("/")),
      ).toEqual(["local"]);
      expect(notes.join("\n")).toMatch(/symlink/);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("reads nothing outside the project root", async () => {
    // A sibling directory holds commands that look global/project-like;
    // the adapter is rooted at `root` and must not see them.
    const root = await makeProject({});
    const sibling = await mkdtemp(join(tmpdir(), "dcl-opencode-sibling-"));
    try {
      await mkdir(join(sibling, ".opencode/commands"), { recursive: true });
      await writeFile(
        join(sibling, ".opencode/commands/sibling.md"),
        "Sibling $ARGUMENTS.",
      );
      const { registry } = await scanOpenCodeRegistry(root);
      expect(registry.commands).toEqual([]);
      expect(registry.completeness).toBe("partial");
      expect(
        registry.sources.some((s) =>
          (s.detail ?? "").includes("no project custom commands discovered"),
        ),
      ).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(sibling, { recursive: true, force: true });
    }
  });

  it("throws on a missing source root or a source root that is a file", async () => {
    await expect(
      loadOpenCodeRegistry(join(tmpdir(), "dcl-opencode-does-not-exist")),
    ).rejects.toThrow(/source root/);
    const root = await makeProject({ "not-a-dir": "x" });
    try {
      await expect(
        loadOpenCodeRegistry(join(root, "not-a-dir")),
      ).rejects.toThrow(/not a directory/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("respects custom targetId and version", async () => {
    const root = await makeProject({
      ".opencode/commands/review.md": "Review $ARGUMENTS.",
    });
    try {
      const registry = await loadOpenCodeRegistry(root, {
        targetId: "my-opencode",
        version: "1.2.3",
      });
      expect(registry.targetId).toBe("my-opencode");
      expect(registry.version).toBe("1.2.3");
      expect(registry.commands[0]?.version).toBe("1.2.3");
      expect(parseRegistry(registry).ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("parseOpenCodeCommandsConfig — JSONC", () => {
  it("parses comments and trailing commas; requires a string template", () => {
    const { commands, notes } = parseOpenCodeCommandsConfig(
      `{
        // a comment
        "commands": {
          "deploy": { "template": "Deploy $ARGUMENTS." },
          "no-template": { "description": "missing template" },
          "string-form": "just a string",
          "nested/cmd": { "template": "Nested $ARGUMENTS." },
          "bad name": { "template": "Bad $ARGUMENTS." },
        },
      }`,
      "opencode.jsonc",
    );
    expect(commands.map((c) => c.path.join("/")).sort()).toEqual([
      "deploy",
      "nested/cmd",
    ]);
    expect(commands.every((c) => c.sourcePath === "opencode.jsonc")).toBe(true);
    expect(notes.join("\n")).toMatch(/no-template.*no string "template"/);
    expect(notes.join("\n")).toMatch(/string-form.*not an object/);
    expect(notes.join("\n")).toMatch(/invalid command name "bad name"/);
  });

  it("accepts the legacy singular \"command\" key only when \"commands\" is absent", () => {
    const legacy = parseOpenCodeCommandsConfig(
      `{ "command": { "test": { "template": "Test $ARGUMENTS." } } }`,
      "opencode.jsonc",
    );
    expect(legacy.commands.map((c) => c.path.join("/"))).toEqual(["test"]);
    expect(legacy.notes.join("\n")).toMatch(/legacy singular "command"/);

    const both = parseOpenCodeCommandsConfig(
      `{
        "commands": { "a": { "template": "A." } },
        "command": { "b": { "template": "B." } }
      }`,
      "opencode.jsonc",
    );
    expect(both.commands.map((c) => c.path.join("/"))).toEqual(["a"]);
  });

  it("never throws on malformed JSONC; returns no commands with a note", () => {
    const malformed = parseOpenCodeCommandsConfig(
      `{ "commands": { "a": { "template": "A." } `,
      "opencode.jsonc",
    );
    expect(malformed.commands).toEqual([]);
    expect(malformed.notes.join("\n")).toMatch(/JSONC parse failed/);

    const notObject = parseOpenCodeCommandsConfig(
      `[1, 2, 3]`,
      "opencode.jsonc",
    );
    expect(notObject.commands).toEqual([]);
    expect(notObject.notes.join("\n")).toMatch(/not a JSON object/);

    const badTable = parseOpenCodeCommandsConfig(
      `{ "commands": "deploy" }`,
      "opencode.jsonc",
    );
    expect(badTable.commands).toEqual([]);
    expect(badTable.notes.join("\n")).toMatch(/"commands" in .* is not an object/);
  });

  it("strips one leading slash from a config command name", () => {
    const { commands } = parseOpenCodeCommandsConfig(
      `{ "commands": { "/review": { "template": "Review." } } }`,
      "opencode.json",
    );
    expect(commands.map((c) => c.path.join("/"))).toEqual(["review"]);
  });
});

describe("scanOpenCodeRegistry — config precedence", () => {
  it("opencode.jsonc wins over opencode.json on a collision; both contribute", async () => {
    const root = await makeProject({
      "opencode.json":
        `{"commands": {"shared": {"template": "JSON."}, "json-only": {"template": "JSON only."}}}`,
      "opencode.jsonc":
        `{ "commands": { "shared": { "template": "JSONC." } } }`,
    });
    try {
      const { registry, notes } = await scanOpenCodeRegistry(root);
      const byName = new Map(
        registry.commands.map((c) => [c.path.join("/"), c]),
      );
      expect([...byName.keys()].sort()).toEqual([
        "json-only",
        "shared",
      ]);
      expect(byName.get("shared")?.sourcePath).toBe("opencode.jsonc");
      expect(byName.get("json-only")?.sourcePath).toBe("opencode.json");
      expect(notes.join("\n")).toMatch(/overridden by opencode\.jsonc/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("JSON config wins over a .md file on a collision; malformed JSONC does not block .md commands", async () => {
    const root = await makeProject({
      ".opencode/commands/review.md": "Review from markdown.",
      ".opencode/commands/local.md": "Local from markdown.",
      "opencode.jsonc": `{ "commands": { "review": { "template": "Review from JSONC." } } `,
    });
    try {
      const { registry, notes } = await scanOpenCodeRegistry(root);
      const byName = new Map(
        registry.commands.map((c) => [c.path.join("/"), c]),
      );
      // Malformed JSONC contributes nothing, so the .md /review stands.
      expect(byName.get("review")?.sourcePath).toBe(
        ".opencode/commands/review.md",
      );
      expect(byName.get("local")?.sourcePath).toBe(
        ".opencode/commands/local.md",
      );
      expect(notes.join("\n")).toMatch(/JSONC parse failed/);
      expect(parseRegistry(registry).ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("an empty project yields an empty partial registry, not unknown", async () => {
    const root = await makeProject({});
    try {
      const registry = await loadOpenCodeRegistry(root);
      expect(registry.commands).toEqual([]);
      expect(registry.completeness).toBe("partial");
      expect(registry.sources.length).toBeGreaterThanOrEqual(2);
      expect(parseRegistry(registry).ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("commandPathFromCommandFile — pure helper", () => {
  it("maps filenames and nested paths to segments", () => {
    expect(commandPathFromCommandFile("review.md")).toEqual({
      path: ["review"],
    });
    expect(commandPathFromCommandFile("team/review.md")).toEqual({
      path: ["team", "review"],
    });
    expect(commandPathFromCommandFile("my-command_v2.md")).toEqual({
      path: ["my-command_v2"],
    });
  });

  it("rejects non-.md files, empty segments and invalid segments", () => {
    expect(commandPathFromCommandFile("notes.txt")).toEqual({
      error: expect.stringContaining("not a .md file"),
    });
    expect(commandPathFromCommandFile("team//review.md")).toEqual({
      error: expect.stringContaining("empty path segment"),
    });
    expect(commandPathFromCommandFile("bad name.md")).toEqual({
      error: expect.stringContaining('invalid command name segment "bad name"'),
    });
    expect(commandPathFromCommandFile(".md")).toEqual({
      error: expect.stringContaining("empty path segment"),
    });
  });
});

describe("loadOpenCodeRegistry — per-scope slash coverage (FIX-R1 P1-R1-02)", () => {
  it("declares the custom scope complete and the built-in scope complete for a pinned version (FIX-R4 P1-R4-01/02)", async () => {
    // Pinned to v2.5.0: the exact-equality assertion only holds for a
    // versioned scan (FIX-R3 P1-R3-01 — an unversioned scan uses the
    // fail-closed union and records no pin; see the next test).
    // FIX-R4: a pinned version's builtin list is proven complete
    // across TUI + server + app, so the adapter now claims builtin
    // "complete" for it — the comparator may then draw a deterministic
    // UNKNOWN for a name in neither scope.
    const registry = await loadOpenCodeRegistry(SAMPLE_PROJECT, {
      version: "2.5.0",
    });
    // Overall stays partial: the registry covers only this target's
    // custom commands plus the pinned version's built-ins (no other
    // version's), so the overall claim stays fail-closed.
    expect(registry.completeness).toBe("partial");
    expect(registry.slashScopeCoverage).toEqual({
      custom: "complete",
      builtin: "complete",
      knownBuiltinNames: [...OPENCODE_KNOWN_BUILTIN_NAMES],
      builtinCoverage: { ...OPENCODE_BUILTIN_COVERAGE_PIN },
    });
    // Every entry is a project custom command.
    expect(registry.commands.length).toBeGreaterThan(0);
    expect(registry.commands.every((c) => c.scope === "custom")).toBe(true);
    // The fragment still conforms to the frozen registry contract.
    expect(parseRegistry(registry).ok).toBe(true);
  });

  it("an unversioned scan uses the fail-closed union and records no pin (FIX-R3 P1-R3-01)", async () => {
    const registry = await loadOpenCodeRegistry(SAMPLE_PROJECT);
    expect(registry.slashScopeCoverage?.custom).toBe("complete");
    expect(registry.slashScopeCoverage?.builtin).toBe("partial");
    expect(registry.slashScopeCoverage?.knownBuiltinNames).toHaveLength(75);
    expect(registry.slashScopeCoverage?.knownBuiltinNames).toContain("share");
    expect(registry.slashScopeCoverage?.knownBuiltinNames).toContain("mo");
    expect(registry.slashScopeCoverage?.knownBuiltinNames).toContain("steps");
    expect(registry.slashScopeCoverage?.knownBuiltinNames).toContain("workspace");
    expect(registry.slashScopeCoverage?.builtinCoverage).toBeUndefined();
    // The fragment still conforms to the frozen registry contract.
    expect(parseRegistry(registry).ok).toBe(true);
  });

  it("the known-built-in list equals the pinned v2.5.0 enumeration (FIX-R2 P1-R2-01)", () => {
    const names = new Set(OPENCODE_KNOWN_BUILTIN_NAMES);
    // The flat list must be exactly the union of the per-surface lists
    // in ./opencode-builtins.ts — a silent edit to either side fails.
    const union = new Set<string>();
    for (const surface of OPENCODE_BUILTIN_NAMES_BY_SURFACE) {
      for (const name of surface.names) union.add(name);
    }
    expect(names).toEqual(union);
    expect(OPENCODE_KNOWN_BUILTIN_NAMES.length).toBe(56);
    // Spot-checks across the three surfaces: the R2 blocker (/plugins),
    // the server commands, the desktop-app-only names, and names the
    // FIX-R1 curated list missed (cd, goal, stats, terminal, worktrees).
    for (const name of [
      "plugins",
      "init",
      "review",
      "goal",
      "agent",
      "model",
      "mcp",
      "cd",
      "stats",
      "terminal",
      "worktrees",
      "project",
      "sessions",
      "resume",
      "continue",
      "models",
      "variants",
      "thinking",
      "effort",
      "connect",
      "login",
      "auth",
      "pair",
      "web",
      "exit",
      "quit",
      "q",
      "open",
      "projects",
      "mcps",
      "btw",
      "diff",
      "skills",
      "editor",
      "highlights",
      "update",
      "restart",
      "find",
      "terminal",
    ]) {
      expect(names.has(name)).toBe(true);
    }
    // Sorted, unique, and non-empty: the comparator relies on the list
    // as a set, and a duplicate would hide a review mistake.
    expect([...OPENCODE_KNOWN_BUILTIN_NAMES].sort()).toEqual([
      ...OPENCODE_KNOWN_BUILTIN_NAMES,
    ]);
    expect(new Set(OPENCODE_KNOWN_BUILTIN_NAMES).size).toBe(
      OPENCODE_KNOWN_BUILTIN_NAMES.length,
    );
    // Names the v2.5.0 re-derivation dropped (see
    // OPENCODE_REMOVED_BUILTIN_NAMES): v1-only or never-built-in names
    // must NOT be treated as known built-ins any more, so a deleted
    // custom command of such a name is reported UNKNOWN from a PINNED
    // target's complete custom scope (FIX-R4 P1-R4-02: on an
    // unversioned/unpinned target the same name is UNVERIFIABLE,
    // because the built-in scope is partial there).
    for (const { name } of OPENCODE_REMOVED_BUILTIN_NAMES) {
      expect(names.has(name)).toBe(false);
    }
    // Deliberately NOT built-ins (synthetic fixture names with no
    // upstream source): a deleted custom command of such a name is
    // reportable UNKNOWN only from a pinned target's complete scopes —
    // never from an unversioned target, where it is UNVERIFIABLE
    // (FIX-R4 P1-R4-02).
    for (const name of ["plan", "doctor", "team"]) {
      expect(names.has(name)).toBe(false);
    }
  });

  it("the builtin coverage pin is the v2.5.0 tag (FIX-R2 P1-R2-01)", () => {
    expect(OPENCODE_BUILTIN_COVERAGE_PIN).toEqual({
      pinnedVersion: "2.5.0",
      source: "anomalyco/opencode",
      retrieved: "2026-12-10",
      tagCommit: "e6b216fd824d02493c7696e0dd012ddead3e6135",
      tarballSha256:
        "db0a2058e44a694dad241f471f0bbd32944f690b5fd56fe02ea1718c8e8c9adf",
    });
  });

  it("an empty project still declares a complete custom scope with no entries", async () => {
    const root = await makeProject({});
    try {
      const registry = await loadOpenCodeRegistry(root);
      expect(registry.commands).toEqual([]);
      expect(registry.completeness).toBe("partial");
      expect(registry.slashScopeCoverage?.custom).toBe("complete");
      expect(registry.slashScopeCoverage?.builtin).toBe("partial");
      expect(parseRegistry(registry).ok).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
