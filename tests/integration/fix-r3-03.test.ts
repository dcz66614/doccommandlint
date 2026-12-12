/**
 * P043 FIX-R3 P2-R3-03 — regression tests for the root symlink boundary
 * (GPT R3 §4.3).
 *
 * The R3 review caught that the adapter skipped symlinks inside command
 * directories but used `stat`/`readFile` (which follow symlinks) for the
 * top-level command directories and config files — so
 * `.opencode/commands -> ~/.config/opencode/commands` would escape the
 * project and read the user's global config, which the plan (T007 §5)
 * forbids. The fix uses `lstat` for top-level dirs and config files and
 * checks with `realpath` that the resolved path stays inside the
 * project root (so even a symlinked intermediate directory, `.opencode`
 * itself, cannot smuggle the scan outside).
 *
 * Each case proves two things: the outside command is NOT discovered,
 * and the custom scope is "partial" (the link may hide real commands),
 * so a document referencing the outside command is only UNVERIFIABLE.
 */

import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { runScan } from "../../src/cli/scan.js";
import { loadOpenCodeRegistry } from "../../src/registry/adapters/opencode.js";

async function writeTree(
  dir: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, text, "utf8");
  }
}

function ruleIds(
  diagnostics: readonly { ruleId: string }[],
): string[] {
  return diagnostics.map((d) => d.ruleId);
}

function configWith(target: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    documents: ["docs/**/*.md"],
    targets: [target],
    anchors: { enabled: false },
    suppressions: [],
  };
}

function opencodeTarget(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "opencode",
    executable: "opencode",
    adapter: "opencode",
    sourceRoot: ".",
    version: "2.5.0",
    probeHelp: false,
    ...extra,
  };
}

describe("FIX-R3 P2-R3-03 — top-level command directory symlink", () => {
  it("a symlinked .opencode/commands is not followed and is a coverage gap", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r303-dir-"));
    const outside = await mkdtemp(path.join(tmpdir(), "dcl-fix-r303-out-"));
    try {
    await writeTree(outside, { "escaped.md": "# escaped\n" });
    await writeTree(dir, {
      // "local" lives in the legacy singular dir, which is NOT symlinked,
      // so it must survive the commands-dir replacement below.
      ".opencode/command/local.md": "# local\n",
      ".opencode/commands/placeholder.md": "# placeholder\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/escaped` for the outside thing.\n\nRun `/local` for the local thing.\n",
    });
    // Replace the real commands dir with a symlink to the outside dir.
    await rm(path.join(dir, ".opencode", "commands"), { recursive: true });
    await symlink(outside, path.join(dir, ".opencode", "commands"));
    const registry = await loadOpenCodeRegistry(dir);
    expect(registry.commands.map((c) => c.path.join("/"))).toEqual(["local"]);
    expect(registry.slashScopeCoverage?.custom).toBe("partial");
    const outcome = await runScan({ cwd: dir, paths: [], formats: ["json"] });
    expect(outcome.exitCode).toBe(0);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    expect(outcome.report.diagnostics[0]?.reference).toBe("/escaped");
    expect(outcome.report.diagnostics[0]?.confidence).toBe("unverifiable");
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("FIX-R3 P2-R3-03 — config file symlink", () => {
  it("a symlinked opencode.json is not followed and is a coverage gap", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r303-cfg-"));
    const outside = await mkdtemp(path.join(tmpdir(), "dcl-fix-r303-out-"));
    try {
    await writeFile(
      path.join(outside, "opencode.json"),
      JSON.stringify({
        commands: { escaped: { template: "escaped $ARGUMENTS" } },
      }),
    );
    await writeTree(dir, {
      ".opencode/commands/local.md": "# local\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/escaped` for the outside thing.\n",
    });
    await symlink(
      path.join(outside, "opencode.json"),
      path.join(dir, "opencode.json"),
    );
    const registry = await loadOpenCodeRegistry(dir);
    expect(registry.commands.map((c) => c.path.join("/"))).toEqual(["local"]);
    expect(registry.slashScopeCoverage?.custom).toBe("partial");
    const outcome = await runScan({ cwd: dir, paths: [], formats: ["json"] });
    expect(outcome.exitCode).toBe(0);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    expect(outcome.report.diagnostics[0]?.reference).toBe("/escaped");
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("FIX-R3 P2-R3-03 — symlinked intermediate directory", () => {
  it("a symlinked .opencode dir resolving outside the project is not followed", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r303-mid-"));
    const outside = await mkdtemp(path.join(tmpdir(), "dcl-fix-r303-out-"));
    try {
    await writeTree(outside, {
      "commands/escaped.md": "# escaped\n",
    });
    await writeTree(dir, {
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/escaped` for the outside thing.\n",
    });
    await symlink(outside, path.join(dir, ".opencode"));
    const registry = await loadOpenCodeRegistry(dir);
    expect(registry.commands).toEqual([]);
    expect(registry.slashScopeCoverage?.custom).toBe("partial");
    expect(
      registry.sources.some((s) =>
        (s.detail ?? "").includes("resolves outside the project root"),
      ),
    ).toBe(true);
    const outcome = await runScan({ cwd: dir, paths: [], formats: ["json"] });
    expect(outcome.exitCode).toBe(0);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    expect(outcome.report.diagnostics[0]?.reference).toBe("/escaped");
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("a symlinked .opencode dir resolving INSIDE the project is followed — the boundary is the project root, not symlinks as such", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r303-in-"));
    await writeTree(dir, {
      "real/commands/inner.md": "# inner\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
    });
    await symlink(path.join(dir, "real"), path.join(dir, ".opencode"));
    try {
      const registry = await loadOpenCodeRegistry(dir);
      // The link stays inside the project, so upstream would read it too:
      // the enumeration is complete, not a gap.
      expect(registry.commands.map((c) => c.path.join("/"))).toEqual(["inner"]);
      expect(registry.slashScopeCoverage?.custom).toBe("complete");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
