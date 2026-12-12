/**
 * P043 FIX-T013-R01-R04 — regression tests for the T013 review findings.
 *
 * Each case replays the reviewer's live probe at scan level (real
 * `runScan` in a fresh temp dir), so a fix that only works at unit
 * level cannot pass here:
 *
 * - R-01 (P1): a partial adapter fragment + a complete manifest must
 *   NOT merge to a complete registry — the adapter's coverage gap
 *   (built-ins / dynamic commands it never emitted) is not closed by
 *   the manifest. `/init` and `/dyn` must only yield
 *   DCL-REGISTRY-INCOMPLETE (exit 0). The legitimate help-snapshot
 *   merge (root + per-subcommand snapshots) must still reach
 *   complete, adapter-only behaviour is unchanged, and manifest-only
 *   UNKNOWN is still correct.
 * - R-02: `/team/review --json` under a complete registry must not
 *   yield DCL-OPTION-UNKNOWN (slash arguments are free text).
 * - R-03: a bare `` `/usr` `` must not be extracted as a slash
 *   reference at all.
 * - R-04 (option (b), ADR-003): `probeHelp.enabled: true` warns
 *   (outcome warnings + CLI stderr) and never probes.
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

function configWith(target: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    documents: ["docs/**/*.md"],
    targets: [target],
    anchors: { enabled: false },
    suppressions: [],
  };
}

describe("FIX-T013-R01 — adapter + complete manifest must not merge to complete", () => {
  it("opencode adapter + complete manifest: /init is only UNVERIFIABLE (exit 0)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r01a-"));
    await writeTree(dir, {
      ".opencode/commands/team/review.md": "# review\n",
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("opencode"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "opencode",
        executable: "opencode",
        adapter: "opencode",
        sourceRoot: ".",
        registryManifest: "registries/manifest.json",
        probeHelp: false,
      }), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/init` to start.\n\nRun `/team/review` for review.\n",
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
  });

  it("gemini adapter (dynamic name) + complete manifest: /dyn is only UNVERIFIABLE (exit 0)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r01b-"));
    await writeTree(dir, {
      "packages/cli/src/ui/commands/help.ts":
        'import type { SlashCommand } from "./types.js";\nexport const helpCommand: SlashCommand = { name: "help", altNames: ["?"], description: "help" };\n',
      "packages/cli/src/ui/commands/dyn.ts":
        'import type { SlashCommand } from "./types.js";\nexport const dynCommand: SlashCommand = { name: makeName(), description: "dynamic" };\nfunction makeName(): string { return "dyn"; }\n',
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("gemini"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "gemini",
        executable: "gemini",
        adapter: "gemini",
        sourceRoot: ".",
        registryManifest: "registries/manifest.json",
        probeHelp: false,
      }), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/dyn` to do the dynamic thing.\n",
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
    expect(outcome.report.diagnostics[0]?.reference).toBe("/dyn");
    expect(outcome.report.diagnostics[0]?.registryCompleteness).toBe(
      "partial",
    );
  });

  it("control: root snapshot + per-subcommand snapshot still merge to complete", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r01c-"));
    await writeTree(dir, {
      "help/root.txt":
        "Usage: gemini [options] [command]\n\nOptions:\n  -h, --help            display help for command\n\nCommands:\n  config                Manage configuration\n",
      "help/config.txt":
        "Usage: gemini config [options]\n\nOptions:\n  --json                output as JSON\n",
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "gemini",
        executable: "gemini",
        adapter: "generic",
        helpSnapshot: "help/root.txt",
        helpSnapshots: [{ commandPath: ["config"], path: "help/config.txt" }],
        probeHelp: false,
      }), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `gemini config --json` to list.\n\nRun `/bogus` in the TUI.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    // The unknown slash command proves the registry really is
    // complete (a partial registry could never yield this error).
    expect(outcome.exitCode).toBe(1);
    expect(ruleIds(outcome.report.diagnostics)).toEqual([
      "DCL-SLASH-UNKNOWN",
    ]);
    expect(outcome.report.diagnostics[0]?.registryCompleteness).toBe(
      "complete",
    );
    expect(outcome.report.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("control: adapter-only behaviour is unchanged (/init stays UNVERIFIABLE)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r01d-"));
    await writeTree(dir, {
      ".opencode/commands/team/review.md": "# review\n",
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "opencode",
        executable: "opencode",
        adapter: "opencode",
        sourceRoot: ".",
        probeHelp: false,
      }), null, 2)}\n`,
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
  });

  it("control: manifest-only UNKNOWN is still correct", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r01e-"));
    await writeTree(dir, {
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("opencode"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "opencode",
        executable: "opencode",
        adapter: "generic",
        registryManifest: "registries/manifest.json",
        probeHelp: false,
      }), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/init` to start.\n",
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
    expect(outcome.report.diagnostics[0]?.confidence).toBe("confirmed");
  });
});

describe("FIX-T013-R02 — slash references are not option-checked", () => {
  it("/team/review --json under a complete registry yields no DCL-OPTION-UNKNOWN", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r02-"));
    const manifest = {
      schemaVersion: 1,
      targetId: "gemini",
      completeness: "complete",
      commands: [
        {
          targetId: "gemini",
          kind: "slash-command",
          path: ["team", "review"],
          aliases: [],
          options: [],
          sourceKind: "manifest",
          completeness: "complete",
          sourcePath: "registries/manifest.json",
        },
        {
          targetId: "gemini",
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
      "registries/manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "gemini",
        executable: "gemini",
        adapter: "generic",
        registryManifest: "registries/manifest.json",
        probeHelp: false,
      }), null, 2)}\n`,
      "docs/a.md": "# A\n\nRun `/team/review --json` for review.\n",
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

describe("FIX-T013-R03 — single-segment system paths are not slash commands", () => {
  it("a bare `/usr` inline code span yields no reference and no diagnostic", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r03-"));
    await writeTree(dir, {
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("gemini"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "gemini",
        executable: "gemini",
        adapter: "generic",
        registryManifest: "registries/manifest.json",
        probeHelp: false,
      }), null, 2)}\n`,
      "docs/a.md": "# A\n\nRun `/usr` somewhere.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.referencesExtracted).toBe(0);
    expect(outcome.report.diagnostics).toEqual([]);
  });
});

describe("FIX-T013-R04 — probeHelp enabled warns and never probes (ADR-003)", () => {
  it("runScan reports one warning per target with probeHelp enabled", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r04-"));
    await writeTree(dir, {
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("gemini"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "gemini",
        executable: "gemini",
        adapter: "generic",
        registryManifest: "registries/manifest.json",
        probeHelp: {
          enabled: true,
          executablePath: "/usr/local/bin/gemini",
          fixedArgs: ["--help"],
        },
      }), null, 2)}\n`,
      "docs/a.md": "# A\n\nRun `gemini --help` first.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.warnings).toHaveLength(1);
    expect(outcome.warnings[0]).toContain("probeHelp is enabled");
    expect(outcome.warnings[0]).toContain("does not run --help probing");
    expect(outcome.warnings[0]).toContain("ADR-003");
    // The warning never changes the exit code.
    expect(outcome.exitCode).toBe(0);
  });

  it("no warning when probeHelp is false or omitted", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r04b-"));
    await writeTree(dir, {
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("gemini"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "gemini",
        executable: "gemini",
        adapter: "generic",
        registryManifest: "registries/manifest.json",
        probeHelp: false,
      }), null, 2)}\n`,
      "docs/a.md": "# A\n\nRun `gemini --help` first.\n",
    });
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.warnings).toEqual([]);
  });

  it("the real CLI prints the warning to stderr and the table report carries it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r04c-"));
    await writeTree(dir, {
      "registries/manifest.json": `${JSON.stringify(rootOnlyManifest("gemini"), null, 2)}\n`,
      ".doccommandlint.json": `${JSON.stringify(configWith({
        id: "gemini",
        executable: "gemini",
        adapter: "generic",
        registryManifest: "registries/manifest.json",
        probeHelp: {
          enabled: true,
          executablePath: "/usr/local/bin/gemini",
          fixedArgs: ["--help"],
        },
      }), null, 2)}\n`,
      "docs/a.md": "# A\n\nRun `gemini --help` first.\n",
    });
    const result = spawnSync(
      process.execPath,
      [TSX_CLI, CLI_ENTRY, "scan"],
      { cwd: dir, encoding: "utf8", timeout: 60_000 },
    );
    expect(result.status).toBe(0);
    expect(result.stderr ?? "").toContain("probeHelp is enabled");
    expect(result.stderr ?? "").toContain("does not run --help probing");
    expect(result.stdout ?? "").toContain("probeHelp is enabled");
    // 30s: this test spawns the real CLI through tsx (~1.7s alone,
    // >5s under a loaded full run); the 5s default times it out.
  }, 30_000);
});
