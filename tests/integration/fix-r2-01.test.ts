/**
 * P043 FIX-R2 P1-R2-01 — regression tests for the version-anchored
 * OpenCode builtin-coverage fix (GPT R2 §4.1/§8).
 *
 * The R2 review caught that the FIX-R1 curated 55-name known-built-in
 * list missed /plugins (a real OpenCode v2 built-in since v2.0.0), so a
 * document referencing /plugins got a deterministic false
 * DCL-SLASH-UNKNOWN whenever the custom scope was complete. The fix
 * re-derived the list from the pinned upstream source (OpenCode v2.5.0,
 * anomalyco/opencode, tag commit e6b216fd… — see
 * src/registry/adapters/opencode-builtins.ts): 56 names across the TUI
 * (50), server (3) and desktop-app (3) surfaces, with the pin recorded
 * on every registry the adapter loads.
 *
 * Each case replays the reviewer's scenario at scan level (real
 * `runScan` in a fresh temp dir), so a fix that only works at unit
 * level cannot pass here:
 *
 * - (a) a doc referencing /plugins with an OpenCode-only registry
 *   stays DCL-REGISTRY-INCOMPLETE (exit 0), never UNKNOWN — the R2
 *   blocker scenario itself.
 * - (b) /plugins with arguments (/plugins list) is likewise
 *   UNVERIFIABLE: only the first segment is matched against the list.
 * - (c) a deleted custom command named like a removed v1 built-in
 *   (/share — removed in OpenCode v2) is a deterministic
 *   DCL-SLASH-UNKNOWN (exit 1): the re-derivation dropped v1-only
 *   names, and a name that is not a v2.5.0 built-in must not hide a
 *   real deletion behind UNVERIFIABLE.
 * - (d) the real CLI exits 0 on a /plugins reference.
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
    // FIX-R3 P1-R3-01: these are v2.5.0 scenarios — the target version
    // must be pinned, because an unversioned target uses the fail-closed
    // union (where /share is a possible built-in) and /share would be
    // UNVERIFIABLE instead of UNKNOWN.
    version: "2.5.0",
    probeHelp: false,
    ...extra,
  };
}

describe("FIX-R2 P1-R2-01 — /plugins is UNVERIFIABLE, never UNKNOWN", () => {
  it("opencode adapter only: /plugins stays UNVERIFIABLE (exit 0)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r201a-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `/plugins` to manage plugins.\n\nRun `/othercommand` for the current thing.\n",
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
    expect(diag?.reference).toBe("/plugins");
    expect(diag?.severity).toBe("info");
    expect(diag?.confidence).toBe("unverifiable");
    expect(diag?.registryCompleteness).toBe("partial");
    expect(diag?.message).toContain("known built-in command");
  });

  it("opencode adapter only: /plugins list (with arguments) is likewise UNVERIFIABLE", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r201b-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md":
        "# Guide\n\nRun `/plugins list` to see installed plugins.\n",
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
    expect(outcome.report.diagnostics[0]?.reference).toBe("/plugins list");
    expect(outcome.report.diagnostics[0]?.confidence).toBe("unverifiable");
  });

  it("opencode adapter only: /share (v1-only, removed in v2) is UNKNOWN (exit 1)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r201c-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/share` for the old thing.\n",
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
    expect(diag?.reference).toBe("/share");
    expect(diag?.severity).toBe("error");
    expect(diag?.confidence).toBe("confirmed");
    expect(diag?.message).toContain("custom slash-command scope");
  });
});

describe("FIX-R2 P1-R2-01 — real CLI exit code", () => {
  it("the real CLI exits 0 on a /plugins reference", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r201d-"));
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
      "docs/guide.md": "# Guide\n\nRun `/plugins` to manage plugins.\n",
    });
    const result = spawnSync(
      process.execPath,
      [TSX_CLI, CLI_ENTRY, "scan"],
      { cwd: dir, encoding: "utf8", timeout: 60_000 },
    );
    expect(result.status).toBe(0);
    expect(result.stdout ?? "").toContain("DCL-REGISTRY-INCOMPLETE");
    expect(result.stdout ?? "").not.toContain("DCL-SLASH-UNKNOWN");
    // 30s: this test spawns the real CLI through tsx (~1.7s alone,
    // >5s under a loaded full run); the 5s default times it out.
  }, 30_000);
});
