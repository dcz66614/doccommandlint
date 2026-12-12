/**
 * P043 FIX-R4 — regression tests for GPT R4 P1-R4-01 and P1-R4-02.
 *
 * P1-R4-01: the v1 pinned lists covered only the TUI + server
 * surfaces; the desktop/web app (`packages/app`) slash commands were
 * missing. GPT named /steps, /model, /mcp, /agent (v1.1.54) and
 * /open, /terminal, /mcp (v1.19.1). The full FIX-R4 enumeration
 * (handoff/FIX-R4/opencode-builtins-app-surfaces.md) found more app
 * names GPT did not name — /open, /terminal, /workspace at v1.1.54
 * and /model, /agent, /workspace at v1.19.1 — and the fix lists all
 * of them. Each case replays the scenario at scan level (real
 * `runScan` in a fresh temp dir).
 *
 * P1-R4-02: the fail-closed union is positive-only. The scan-level
 * cases here lock the version-difference behaviour of the new app
 * names; the unversioned-UNVERIFIABLE premise is locked in
 * tests/integration/fix-r1-02.test.ts and fix-r3-01.test.ts.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { runScan } from "../../src/cli/scan.js";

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

function opencodeTarget(version: string): Record<string, unknown> {
  return {
    id: "opencode",
    executable: "opencode",
    adapter: "opencode",
    sourceRoot: ".",
    version,
    probeHelp: false,
  };
}

/** Scan a project whose doc references one slash name, under one pinned version. */
async function scanReference(
  reference: string,
  targetVersion: string,
): Promise<{
  exitCode: number;
  ruleIds: string[];
  diagnostics: readonly { reference?: string; confidence?: string }[];
}> {
  const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r4-"));
  try {
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget(targetVersion)), null, 2)}\n`,
      "docs/guide.md": `# Guide\n\nRun \`${reference}\` for the thing.\n`,
    });
    const outcome = await runScan({ cwd: dir, paths: [], formats: ["json"] });
    return {
      exitCode: outcome.exitCode,
      ruleIds: ruleIds(outcome.report.diagnostics),
      diagnostics: outcome.report.diagnostics,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("FIX-R4 P1-R4-01 — v1.1.54 app-surface built-ins are UNVERIFIABLE, never UNKNOWN", () => {
  // GPT named these four; the FIX-R4 enumeration adds /open,
  // /terminal, /workspace (all three are app-only at v1.1.54).
  for (const name of [
    "steps",
    "model",
    "mcp",
    "agent",
    "open",
    "terminal",
    "workspace",
  ]) {
    it(`v1.1.54 target: /${name} is UNVERIFIABLE (exit 0) — app built-in at v1.1.54`, async () => {
      const result = await scanReference(`/${name}`, "1.1.54");
      expect(result.exitCode).toBe(0);
      expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
      expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
    });
  }
});

describe("FIX-R4 P1-R4-01 — v1.19.1 app-surface built-ins are UNVERIFIABLE, never UNKNOWN", () => {
  // GPT named these three; the FIX-R4 enumeration adds /model,
  // /agent, /workspace (all three are app-only at v1.19.1).
  for (const name of [
    "open",
    "terminal",
    "mcp",
    "model",
    "agent",
    "workspace",
  ]) {
    it(`v1.19.1 target: /${name} is UNVERIFIABLE (exit 0) — app built-in at v1.19.1`, async () => {
      const result = await scanReference(`/${name}`, "1.19.1");
      expect(result.exitCode).toBe(0);
      expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
      expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
    });
  }
});

describe("FIX-R4 P1-R4-01 — the same names are NOT built-ins in other pinned versions", () => {
  it("v1.19.1 target: /steps is UNKNOWN (exit 1) — app-only at v1.1.54, gone by v1.19.1", async () => {
    const result = await scanReference("/steps", "1.19.1");
    expect(result.exitCode).toBe(1);
    expect(result.ruleIds).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(result.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("v2.5.0 target: /workspace is UNKNOWN (exit 1) — app-only in v1, no workspace slash in v2.5.0", async () => {
    const result = await scanReference("/workspace", "2.5.0");
    expect(result.exitCode).toBe(1);
    expect(result.ruleIds).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(result.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("v2.5.0 target: /steps is UNKNOWN (exit 1) — not a v2.5.0 built-in on any surface", async () => {
    const result = await scanReference("/steps", "2.5.0");
    expect(result.exitCode).toBe(1);
    expect(result.ruleIds).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(result.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("v2.5.0 target: /model is UNVERIFIABLE (exit 0) — app built-in at v2.5.0 (verified complete)", async () => {
    const result = await scanReference("/model", "2.5.0");
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
  });
});
