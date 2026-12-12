/**
 * P043 FIX-R1 P1-R1-02 — regression tests for the OpenCode per-scope
 * slash completeness fix (GPT R1 §4.1/§8).
 *
 * Each case replays the reviewer's scenario at scan level (real
 * `runScan` in a fresh temp dir), so a fix that only works at unit
 * level cannot pass here:
 *
 * - (a) a deleted project custom slash command (`/mycommand`, project
 *   defines only `/othercommand`) is a deterministic
 *   DCL-SLASH-UNKNOWN (exit 1) even though the OpenCode registry
 *   overall is partial for built-ins.
 * - (b) an unknown built-in (`/init`) with an OpenCode-only registry
 *   stays DCL-REGISTRY-INCOMPLETE (exit 0), never UNKNOWN.
 * - (c) a custom command supplemented by a manifest still resolves,
 *   and a built-in listed in that manifest resolves too (no
 *   regression of the R-01 fix: the overall registry still reports
 *   partial, and an unlisted known built-in stays UNVERIFIABLE).
 * - (d) adapter + complete manifest: the R-01 overall-partial rule
 *   still holds (`/init` UNVERIFIABLE) while the custom scope
 *   survives the merge (`/mycommand` UNKNOWN).
 * - (e) the real CLI exits 1 on a deleted custom command.
 *
 * FIX-R4 P1-R4-02 (GPT R4): the deterministic UNKNOWN above holds
 * only for a PINNED target version, whose builtin list is proven
 * complete. The targets in this file therefore declare
 * `version: "2.5.0"` (the default in `opencodeTarget` below); the
 * unversioned counterparts — same scenarios, no version — are
 * UNVERIFIABLE and are locked in the last describe block.
 */

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runScan } from "../../src/cli/scan.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const TSX_CLI = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const CLI_ENTRY = path.join(REPO_ROOT, "src", "cli", "index.ts");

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
    // FIX-R4 P1-R4-02: deterministic UNKNOWN needs a pinned version
    // (proven-complete builtin scope). The default target pins 2.5.0
    // so the capability cases below keep asserting UNKNOWN; the
    // unversioned block at the end of this file uses opencodeTarget
    // with version explicitly removed.
    version: "2.5.0",
    probeHelp: false,
    ...extra,
  };
}

/** Same target with no version declared (FIX-R4 unversioned cases). */
function opencodeTargetUnversioned(): Record<string, unknown> {
  return {
    id: "opencode",
    executable: "opencode",
    adapter: "opencode",
    sourceRoot: ".",
    probeHelp: false,
  };
}

/** A complete manifest that lists only the CLI root entry (as in the T013 probes). */
function rootOnlyManifest(targetId: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    targetId,
    completeness: "complete",
    commands: [
      {
        targetId,
        kind: "cli-command",
        path: [],
        aliases: [],
        options: [{ long: "help", short: "h", scopePath: [] }],
        sourceKind: "manifest",
        completeness: "complete",
        sourcePath: "registries/manifest.json",
      },
    ],
    sources: [{ kind: "manifest", path: "registries/manifest.json" }],
  };
}

describe("FIX-R1 P1-R1-02 — deleted custom slash command is deterministic UNKNOWN", () => {
  it("opencode adapter only: /mycommand is DCL-SLASH-UNKNOWN (exit 1), /othercommand valid", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r102a-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `/mycommand` for the old thing.\n\nRun `/othercommand` for the current thing.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(1);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-SLASH-UNKNOWN",
    ]);
    const diag = outcome.report.diagnostics[0];
    expect(diag?.reference).toBe("/mycommand");
    expect(diag?.severity).toBe("error");
    expect(diag?.confidence).toBe("confirmed");
    expect(diag?.message).toContain("custom slash-command scope");
  });

  it("opencode adapter only: /init stays UNVERIFIABLE (exit 0), never UNKNOWN", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r102b-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/init` to start.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(0);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    const diag = outcome.report.diagnostics[0];
    expect(diag?.reference).toBe("/init");
    expect(diag?.severity).toBe("info");
    expect(diag?.confidence).toBe("unverifiable");
    expect(diag?.registryCompleteness).toBe("partial");
    expect(diag?.message).toContain("known built-in command");
  });

  it("deleted custom subcommand under a custom group is UNKNOWN", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r102c-"));
    await writeTree(dir, {
      ".opencode/commands/team/review.md": "# review\n",
      ".opencode/commands/team/plan.md": "# plan\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/team/delete` for the old thing.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(1);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-SLASH-UNKNOWN",
    ]);
    expect(outcome.report.diagnostics[0]?.reference).toBe("/team/delete");
    expect(outcome.report.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("control: a doc referencing only existing custom commands is clean (exit 0)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r102d-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".opencode/commands/team/review.md": "# review\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `/othercommand` and `/team/review`.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.diagnostics).toEqual([]);
  });
});

describe("FIX-R1 P1-R1-02 — manifest supplementation still resolves (R-01 no regression)", () => {
  it("manifest listing /init resolves it; unlisted known built-in stays UNVERIFIABLE; overall still partial", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r102e-"));
    const manifest = {
      schemaVersion: 1,
      targetId: "opencode",
      completeness: "complete",
      commands: [
        {
          targetId: "opencode",
          kind: "slash-command",
          path: ["init"],
          aliases: [],
          options: [],
          sourceKind: "manifest",
          completeness: "complete",
          sourcePath: "registries/manifest.json",
        },
        {
          targetId: "opencode",
          kind: "cli-command",
          path: [],
          aliases: [],
          options: [{ long: "help", short: "h", scopePath: [] }],
          sourceKind: "manifest",
          completeness: "complete",
          sourcePath: "registries/manifest.json",
        },
      ],
      sources: [{ kind: "manifest", path: "registries/manifest.json" }],
    };
    await writeTree(dir, {
      ".opencode/commands/team/review.md": "# review\n",
      "registries/manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget({ registryManifest: "registries/manifest.json" })), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `/init` to start.\n\nRun `/team/review` for review.\n\nRun `/sessions` to switch.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    // /init and /team/review resolve; only /sessions is unverifiable,
    // so the exit code stays 0.
    expect(outcome.exitCode).toBe(0);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    const diag = outcome.report.diagnostics[0];
    expect(diag?.reference).toBe("/sessions");
    expect(diag?.registryCompleteness).toBe("partial");
    expect(diag?.confidence).toBe("unverifiable");
  });

  it("adapter + complete manifest (root CLI only): /mycommand UNKNOWN, /init UNVERIFIABLE", async () => {
    // The R-01 overall-partial rule still holds — the manifest does
    // not close the adapter's built-in gap — while the custom scope
    // survives the merge and still proves the deleted command absent.
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r102f-"));
    await writeTree(dir, {
      ".opencode/commands/team/review.md": "# review\n",
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("opencode"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget({ registryManifest: "registries/manifest.json" })), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `/mycommand` for the old thing.\n\nRun `/init` to start.\n\nRun `/team/review` for review.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(1);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-SLASH-UNKNOWN",
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    expect(outcome.report.diagnostics[0]?.reference).toBe("/mycommand");
    expect(outcome.report.diagnostics[0]?.confidence).toBe("confirmed");
    expect(outcome.report.diagnostics[1]?.reference).toBe("/init");
    expect(outcome.report.diagnostics[1]?.registryCompleteness).toBe(
      "partial",
    );
  });
});

describe("FIX-R1 P1-R1-02 — real CLI exit code", () => {
  it("the real CLI exits 1 on a deleted custom command", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r102g-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/mycommand` for the old thing.\n",
    });
    const result = spawnSync(
      process.execPath,
      [TSX_CLI, CLI_ENTRY, "scan"],
      { cwd: dir, encoding: "utf8", timeout: 60_000 },
    );
    expect(result.status).toBe(1);
    expect(result.stdout ?? "").toContain("DCL-SLASH-UNKNOWN");
    expect(result.stdout ?? "").toContain("/mycommand");
    // 30s: this test spawns the real CLI through tsx (~1.7s alone,
    // >5s under a loaded full run); the 5s default times it out.
  }, 30_000);
});

describe("FIX-R4 P1-R4-02 — unversioned target: deleted custom commands are UNVERIFIABLE, never UNKNOWN", () => {
  it("unversioned target: /mycommand is UNVERIFIABLE (exit 0)", async () => {
    // Same scenario as case (a), but with no version declared: the
    // builtin scope is partial (fail-closed union, positive-only), so
    // /mycommand may be a built-in of the true version.
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r402a-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTargetUnversioned()), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `/mycommand` for the old thing.\n\nRun `/othercommand` for the current thing.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(0);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    const diag = outcome.report.diagnostics[0];
    expect(diag?.reference).toBe("/mycommand");
    expect(diag?.severity).toBe("info");
    expect(diag?.confidence).toBe("unverifiable");
    expect(diag?.registryCompleteness).toBe("partial");
  });

  it("unversioned target: deleted custom subcommand /team/delete is UNVERIFIABLE (exit 0)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r402b-"));
    await writeTree(dir, {
      ".opencode/commands/team/review.md": "# review\n",
      ".opencode/commands/team/plan.md": "# plan\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTargetUnversioned()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/team/delete` for the old thing.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(0);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    expect(outcome.report.diagnostics[0]?.reference).toBe("/team/delete");
    expect(outcome.report.diagnostics[0]?.confidence).toBe("unverifiable");
  });

  it("unversioned target: the real CLI exits 0 on a deleted custom command", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r402c-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTargetUnversioned()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/mycommand` for the old thing.\n",
    });
    const result = spawnSync(
      process.execPath,
      [TSX_CLI, CLI_ENTRY, "scan"],
      { cwd: dir, encoding: "utf8", timeout: 60_000 },
    );
    expect(result.status).toBe(0);
    expect(result.stdout ?? "").toContain("DCL-REGISTRY-INCOMPLETE");
    expect(result.stdout ?? "").not.toContain("DCL-SLASH-UNKNOWN");
  }, 30_000);
});
