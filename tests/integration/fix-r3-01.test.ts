/**
 * P043 FIX-R3 P1-R3-01 — regression tests for the target-version contract
 * (GPT R3 §4.1).
 *
 * The R3 review caught that the builtin list was pinned to OpenCode v2.5.0
 * while the scan target had no version binding at all, so a v1.1.54 target
 * with a document referencing /share got a deterministic false
 * DCL-SLASH-UNKNOWN: /share is a live built-in in v1.1.54 (copy-share-link
 * / Session Sharing) and was only discontinued in v1.19.1. The fix adds an
 * explicit target-version contract: the target's declared `version` selects
 * the pinned list for that version (1.1.54, 1.19.1, 2.5.0 — each derived
 * from its tag tarball; see src/registry/adapters/opencode-builtins.ts);
 * an undeclared or unpinned version uses the fail-closed union across all
 * pinned versions and records NO pin, so a name that could be a built-in
 * in some version is UNVERIFIABLE, never UNKNOWN. FIX-R4 P1-R4-02
 * corrected the premise further: the union is POSITIVE-ONLY, so an
 * unmatched slash reference is UNVERIFIABLE on an unversioned/unpinned
 * target even when its name is in NO pinned list ("not in the union"
 * does not prove "not a built-in of the true version"); a deterministic
 * UNKNOWN needs a pinned version (proven-complete builtin scope) or a
 * user-supplied complete manifest. The /plan case below locks that in.
 * FIX-R4 P1-R4-01 also completed the v1 lists with the desktop/web app
 * surface (v1.1.54: 41 names, v1.19.1: 49 names; union 75).
 *
 * Each scan-level case replays the reviewer's scenario at scan level (real
 * `runScan` in a fresh temp dir), so a fix that only works at unit level
 * cannot pass here. The unit cases lock the resolver's lists and pins.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { runScan } from "../../src/cli/scan.js";
import {
  OPENCODE_KNOWN_BUILTIN_NAMES,
  OPENCODE_KNOWN_BUILTIN_NAMES_ALL_VERSIONS,
  resolveOpenCodeBuiltinCoverage,
} from "../../src/registry/adapters/opencode-builtins.js";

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
    probeHelp: false,
    ...extra,
  };
}

/** Scan a project whose doc references one slash name, under one target version. */
async function scanReference(
  reference: string,
  targetVersion: string | undefined,
): Promise<{ exitCode: number; ruleIds: string[]; diagnostics: readonly { reference?: string; confidence?: string }[] }> {
  const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r301-"));
  try {
    const target =
      targetVersion === undefined
        ? opencodeTarget()
        : opencodeTarget({ version: targetVersion });
    await writeTree(dir, {
      ".opencode/commands/othercommand.md": "# othercommand\n",
      ".doccommandlint.json": `${JSON.stringify(configWith(target), null, 2)}\n`,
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

describe("FIX-R3 P1-R3-01 — version-difference regressions (scan level)", () => {
  it("v1.1.54 target: /share is UNVERIFIABLE (exit 0) — it is a live built-in there", async () => {
    const result = await scanReference("/share", "1.1.54");
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
  });

  it("v1.1.54 target: /plugins is UNKNOWN (exit 1) — no slash for it in v1.1.54", async () => {
    const result = await scanReference("/plugins", "1.1.54");
    expect(result.exitCode).toBe(1);
    expect(result.ruleIds).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(result.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("v1.19.1 target: /share is UNKNOWN (exit 1) — Session Sharing was discontinued by then", async () => {
    const result = await scanReference("/share", "1.19.1");
    expect(result.exitCode).toBe(1);
    expect(result.ruleIds).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(result.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("v1.19.1 target: /diff is UNVERIFIABLE (exit 0) — it gained its slash by v1.19.1", async () => {
    const result = await scanReference("/diff", "1.19.1");
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
  });

  it("v1.19.1 target: /mo is UNVERIFIABLE (exit 0) — a v1.19.1-only alias of /models", async () => {
    const result = await scanReference("/mo", "1.19.1");
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
  });

  it("v2.5.0 target: /mo is UNKNOWN (exit 1) — the alias is gone in v2.5.0", async () => {
    const result = await scanReference("/mo", "2.5.0");
    expect(result.exitCode).toBe(1);
    expect(result.ruleIds).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(result.diagnostics[0]?.confidence).toBe("confirmed");
  });

  it("unversioned target: /share is UNVERIFIABLE (exit 0) — it could be a built-in in some version", async () => {
    const result = await scanReference("/share", undefined);
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
  });

  it("unversioned target: /plan is UNVERIFIABLE (exit 0) — FIX-R4 P1-R4-02: not in the union does not prove not a built-in of the true version", async () => {
    const result = await scanReference("/plan", undefined);
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
  });

  it("unknown version target: /plan is UNVERIFIABLE (exit 0) — unpinned versions use the union, which is positive-only", async () => {
    const result = await scanReference("/plan", "9.9.9");
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
  });

  it("unknown version target: /share is UNVERIFIABLE (exit 0) — unpinned versions use the union", async () => {
    const result = await scanReference("/share", "9.9.9");
    expect(result.exitCode).toBe(0);
    expect(result.ruleIds).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(result.diagnostics[0]?.confidence).toBe("unverifiable");
  });
});

describe("FIX-R3 P1-R3-01 — resolveOpenCodeBuiltinCoverage (unit level)", () => {
  it("pins v1.1.54 to its 41-name list and tag (FIX-R4 P1-R4-01: +7 app-surface names)", () => {
    const resolved = resolveOpenCodeBuiltinCoverage("1.1.54");
    expect(resolved.knownBuiltinNames).toHaveLength(41);
    expect(resolved.knownBuiltinNames).toContain("share");
    expect(resolved.knownBuiltinNames).toContain("unshare");
    expect(resolved.knownBuiltinNames).toContain("steps");
    expect(resolved.knownBuiltinNames).toContain("workspace");
    expect(resolved.knownBuiltinNames).toContain("open");
    expect(resolved.knownBuiltinNames).toContain("terminal");
    expect(resolved.knownBuiltinNames).toContain("model");
    expect(resolved.knownBuiltinNames).toContain("mcp");
    expect(resolved.knownBuiltinNames).toContain("agent");
    expect(resolved.knownBuiltinNames).not.toContain("plugins");
    expect(resolved.knownBuiltinNames).not.toContain("diff");
    expect(resolved.builtinComplete).toBe(true);
    expect(resolved.builtinCoverage).toEqual({
      pinnedVersion: "1.1.54",
      source: "anomalyco/opencode",
      retrieved: "2026-12-10",
      tagCommit: "1d11a0adfd145302a158d6afa75660f45d82a5a9",
      tarballSha256:
        "a480e8dd2386bb35292d481dbdc947ba746af83296b9600fe9874d4f78213aea",
    });
  });

  it("pins v1.19.1 to its 49-name list and tag (FIX-R4 P1-R4-01: +6 app-surface names)", () => {
    const resolved = resolveOpenCodeBuiltinCoverage("1.19.1");
    expect(resolved.knownBuiltinNames).toHaveLength(49);
    expect(resolved.knownBuiltinNames).toContain("diff");
    expect(resolved.knownBuiltinNames).toContain("mo");
    expect(resolved.knownBuiltinNames).toContain("workspaces");
    expect(resolved.knownBuiltinNames).toContain("workspace");
    expect(resolved.knownBuiltinNames).toContain("open");
    expect(resolved.knownBuiltinNames).toContain("terminal");
    expect(resolved.knownBuiltinNames).toContain("model");
    expect(resolved.knownBuiltinNames).toContain("mcp");
    expect(resolved.knownBuiltinNames).toContain("agent");
    expect(resolved.knownBuiltinNames).not.toContain("share");
    expect(resolved.knownBuiltinNames).not.toContain("unshare");
    expect(resolved.knownBuiltinNames).not.toContain("plugins");
    expect(resolved.builtinComplete).toBe(true);
    expect(resolved.builtinCoverage).toEqual({
      pinnedVersion: "1.19.1",
      source: "anomalyco/opencode",
      retrieved: "2026-12-10",
      tagCommit: "4a929747483f9e19b05c7cf944fc0aca6e5111b0",
      tarballSha256:
        "d96b32749ab8e96fa553086d9d03c0356022a3af312911ed065bd69f22c261be",
    });
  });

  it("pins v2.5.0 to its 56-name list and tag", () => {
    const resolved = resolveOpenCodeBuiltinCoverage("2.5.0");
    expect(resolved.knownBuiltinNames).toHaveLength(56);
    expect(resolved.builtinComplete).toBe(true);
    expect([...resolved.knownBuiltinNames].sort()).toEqual([
      ...OPENCODE_KNOWN_BUILTIN_NAMES,
    ]);
    expect(resolved.builtinCoverage?.pinnedVersion).toBe("2.5.0");
    expect(resolved.builtinCoverage?.tagCommit).toBe(
      "e6b216fd824d02493c7696e0dd012ddead3e6135",
    );
    expect(resolved.builtinCoverage?.tarballSha256).toBe(
      "db0a2058e44a694dad241f471f0bbd32944f690b5fd56fe02ea1718c8e8c9adf",
    );
  });

  it("an undeclared version uses the fail-closed union (75 names) and records no pin", () => {
    const resolved = resolveOpenCodeBuiltinCoverage(undefined);
    expect(resolved.knownBuiltinNames).toHaveLength(75);
    expect(resolved.builtinComplete).toBe(false);
    expect([...resolved.knownBuiltinNames].sort()).toEqual([
      ...OPENCODE_KNOWN_BUILTIN_NAMES_ALL_VERSIONS,
    ]);
    expect(resolved.builtinCoverage).toBeUndefined();
    // v1-only names, v1.19.1-only names, the v1 app-only names and the
    // four legacy unverified names are all in the union, so none of
    // them can be UNKNOWN from an unversioned target.
    for (const name of [
      "share",
      "unshare",
      "summarize",
      "timestamps",
      "mo",
      "move",
      "org",
      "warp",
      "workspaces",
      "steps",
      "workspace",
      "details",
      "import",
      "session",
      "theme",
    ]) {
      expect(resolved.knownBuiltinNames).toContain(name);
    }
    expect(resolved.knownBuiltinNames).not.toContain("plan");
  });

  it("an unpinned version uses the same union and no pin, and surrounding whitespace is trimmed", () => {
    const resolved = resolveOpenCodeBuiltinCoverage("9.9.9");
    expect(resolved.knownBuiltinNames).toHaveLength(75);
    expect(resolved.builtinComplete).toBe(false);
    expect(resolved.builtinCoverage).toBeUndefined();
    expect(resolveOpenCodeBuiltinCoverage(" 2.5.0 ").builtinCoverage?.pinnedVersion).toBe(
      "2.5.0",
    );
  });
});
