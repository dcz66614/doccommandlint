/**
 * P043 FIX-R3 P1-R3-02 — regression tests for structured coverage state
 * (GPT R3 §4.2).
 *
 * The R3 review caught that the OpenCode adapter declared the custom scope
 * "complete" even when its enumeration was provably incomplete: a directory
 * deeper than the 16-level cap, a directory that cannot be read, more than
 * 2,000 command files, a top-level directory that cannot be stat'ed, or a
 * config file that cannot be read were all swallowed as "not found", while
 * the coverage claim stayed "complete" — so a skipped real command got a
 * deterministic false DCL-SLASH-UNKNOWN. The fix gives scanCommandDir() a
 * structured coverage state (coverageComplete + gaps), downgrades the
 * custom scope to "partial" on any real gap, and distinguishes a genuine
 * ENOENT from a permission error.
 *
 * The unreadable-directory case cannot be tested in-process on this VM:
 * the test runner runs as root, and root bypasses file permissions, so
 * `chmod 000` does not block `readdir`. That case runs the adapter in a
 * `nobody` subprocess (see the "unreadable directory" test), where the
 * permission really bites; the error classifier itself is unit-tested
 * here so the logic is covered even where the subprocess cannot run.
 */

import { spawnSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runScan } from "../../src/cli/scan.js";
import {
  classifyFsError,
  loadOpenCodeRegistry,
  scanOpenCodeRegistry,
} from "../../src/registry/adapters/opencode.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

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

describe("FIX-R3 P1-R3-02 — classifyFsError", () => {
  it("treats only ENOENT/ENOTDIR as not-found; every other failure is unreadable", () => {
    const notFound = (code: string) =>
      Object.assign(new Error(code), { code });
    expect(classifyFsError(notFound("ENOENT"))).toBe("not-found");
    expect(classifyFsError(notFound("ENOTDIR"))).toBe("not-found");
    for (const code of ["EACCES", "EPERM", "ELOOP", "EIO", "ENAMETOOLONG"]) {
      expect(classifyFsError(notFound(code))).toBe("unreadable");
    }
    expect(classifyFsError(new Error("boom"))).toBe("unreadable");
    expect(classifyFsError("a string, not an error")).toBe("unreadable");
    expect(classifyFsError(undefined)).toBe("unreadable");
  });
});

describe("FIX-R3 P1-R3-02 — depth cap is a coverage gap", () => {
  it("a command deeper than 16 levels yields custom partial and only UNVERIFIABLE", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r302-depth-"));
    try {
      // 17 nested directories: the file sits at walk depth 17, past the cap.
      const deep = Array.from({ length: 17 }, (_, i) => `d${i + 1}`).join("/");
      const deepRef = `/${deep}/deepcmd`;
      await writeTree(dir, {
        [`.opencode/commands/${deep}/deepcmd.md`]: "# deepcmd\n",
        ".opencode/commands/visible.md": "# visible\n",
        ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
        "docs/guide.md": `# Guide\n\nRun \`${deepRef}\` for the deep thing.\n\nRun \`/visible\` for the visible thing.\n`,
      });
      const registry = await loadOpenCodeRegistry(dir);
      expect(registry.slashScopeCoverage?.custom).toBe("partial");
      expect(
        registry.commands.map((c) => c.path.join("/")),
      ).toContain("visible");
      expect(
        registry.commands.map((c) => c.path.join("/")),
      ).not.toContain(`${deep}/deepcmd`);
      expect(
        registry.sources.some((s) =>
          (s.detail ?? "").includes("directory depth exceeds"),
        ),
      ).toBe(true);
      const outcome = await runScan({ cwd: dir, paths: [], formats: ["json"] });
      expect(outcome.exitCode).toBe(0);
      expect(ruleIds(outcome.report.diagnostics)).toEqual([
        "DCL-REGISTRY-INCOMPLETE",
      ]);
      expect(outcome.report.diagnostics[0]?.reference).toBe(deepRef);
      expect(outcome.report.diagnostics[0]?.confidence).toBe("unverifiable");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("FIX-R3 P1-R3-02 — file-count cap is a coverage gap", () => {
  it("more than 2,000 command files yields custom partial and only UNVERIFIABLE for a skipped one", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r302-count-"));
    try {
      const commandsDir = path.join(dir, ".opencode", "commands");
      await mkdir(commandsDir, { recursive: true });
      const created: string[] = [];
      for (let i = 0; i < 2001; i += 1) {
        const name = `cmd${String(i).padStart(4, "0")}`;
        created.push(name);
        await writeFile(path.join(commandsDir, `${name}.md`), `# ${name}\n`);
      }
      const registry = await loadOpenCodeRegistry(dir);
      expect(registry.slashScopeCoverage?.custom).toBe("partial");
      const found = new Set(
        registry.commands.map((c) => c.path.join("/")),
      );
      // At least one created command must be missing (the cap is 2,000).
      const missing = created.filter((name) => !found.has(name));
      expect(missing.length).toBeGreaterThanOrEqual(1);
      expect(
        registry.sources.some((s) =>
          (s.detail ?? "").includes("file limit reached"),
        ),
      ).toBe(true);
      // A document referencing a skipped real command is UNVERIFIABLE.
      const skipped = missing[0] as string;
      await writeTree(dir, {
        ".doccommandlint.json": `${JSON.stringify(configWith(opencodeTarget()), null, 2)}\n`,
        "docs/guide.md": `# Guide\n\nRun \`/${skipped}\` for the skipped thing.\n`,
      });
      const outcome = await runScan({ cwd: dir, paths: [], formats: ["json"] });
      expect(outcome.exitCode).toBe(0);
      expect(ruleIds(outcome.report.diagnostics)).toEqual([
        "DCL-REGISTRY-INCOMPLETE",
      ]);
      expect(outcome.report.diagnostics[0]?.reference).toBe(`/${skipped}`);
      expect(outcome.report.diagnostics[0]?.confidence).toBe("unverifiable");
    } finally {
      // 2,001 files is ~8 MB on /tmp (a 512 MB tmpfs shared by every
      // agent on this VM): always clean up, even on failure.
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("FIX-R3 P1-R3-02 — top-level stat/read failures are not all not-found", () => {
  it("a dangling symlink command directory is a gap, not an absent directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r302-dangle-"));
    try {
      await mkdir(path.join(dir, ".opencode"), { recursive: true });
      await symlink(
        path.join(dir, "does-not-exist"),
        path.join(dir, ".opencode", "commands"),
      );
      const { registry, notes } = await scanOpenCodeRegistry(dir);
      expect(registry.slashScopeCoverage?.custom).toBe("partial");
      expect(notes.join("\n")).toMatch(/symlink/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a malformed JSONC config is a gap, and does not block .md commands", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-fix-r302-jsonc-"));
    try {
      await writeTree(dir, {
        ".opencode/commands/visible.md": "# visible\n",
        "opencode.jsonc": "{ this is not valid jsonc ",
      });
      const { registry, notes } = await scanOpenCodeRegistry(dir);
      expect(registry.slashScopeCoverage?.custom).toBe("partial");
      expect(notes.join("\n")).toMatch(/JSONC parse failed/);
      expect(registry.commands.map((c) => c.path.join("/"))).toEqual([
        "visible",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("FIX-R3 P1-R3-02 — unreadable directory (nobody subprocess)", () => {
  it("a mode-000 subdirectory hides its command and yields custom partial", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "dcl-fix-r302-nobody-"));
    const runnerDir = path.join(base, "runner");
    const fixtureDir = path.join(base, "fixture");
    // mkdtemp creates 0700; nobody must be able to traverse the base.
    await chmod(base, 0o755);
    try {
      // The adapter sources + the one runtime dependency, copied so the
      // subprocess can import them without touching the repo tree.
      await cp(path.join(REPO_ROOT, "src"), path.join(runnerDir, "src"), {
        recursive: true,
      });
      await cp(
        path.join(REPO_ROOT, "node_modules", "jsonc-parser"),
        path.join(runnerDir, "node_modules", "jsonc-parser"),
        { recursive: true },
      );
      // Plain `node` type-stripping does NOT resolve the `.js` -> `.ts`
      // specifiers this codebase uses, so the runner goes through the
      // repo's tsx (plus its esbuild dependency and platform binary).
      await cp(
        path.join(REPO_ROOT, "node_modules", "tsx"),
        path.join(runnerDir, "node_modules", "tsx"),
        { recursive: true },
      );
      await cp(
        path.join(REPO_ROOT, "node_modules", "esbuild"),
        path.join(runnerDir, "node_modules", "esbuild"),
        { recursive: true },
      );
      await cp(
        path.join(REPO_ROOT, "node_modules", "@esbuild"),
        path.join(runnerDir, "node_modules", "@esbuild"),
        { recursive: true },
      );
      await writeFile(
        path.join(runnerDir, "runner.mjs"),
        [
          `import { scanOpenCodeRegistry } from "./src/registry/adapters/opencode.ts";`,
          `const { registry } = await scanOpenCodeRegistry(process.argv[2]);`,
          `console.log(JSON.stringify({`,
          `  custom: registry.slashScopeCoverage?.custom,`,
          `  names: registry.commands.map((c) => c.path.join("/")),`,
          `}));`,
          ``,
        ].join("\n"),
      );
      // This shell's umask is 0007, so fresh/copied files are group-only
      // (0660/0770) and nobody cannot read them. Make the whole runner
      // tree world-readable/executable — it is inert copied source.
      {
        const chmodResult = spawnSync("chmod", ["-R", "a+rX", runnerDir], {
          encoding: "utf8",
          timeout: 30_000,
        });
        expect(chmodResult.error).toBeUndefined();
        expect(chmodResult.status).toBe(0);
      }
      // Fixture: one visible command, one hidden behind a mode-000 dir.
      // Every path component except the secret dir is world-readable so
      // the nobody user can traverse it.
      await writeTree(fixtureDir, {
        ".opencode/commands/visible.md": "# visible\n",
        ".opencode/commands/secret/hidden.md": "# hidden\n",
      });
      await chmod(fixtureDir, 0o755);
      await chmod(path.join(fixtureDir, ".opencode"), 0o755);
      await chmod(path.join(fixtureDir, ".opencode", "commands"), 0o755);
      await chmod(path.join(fixtureDir, ".opencode", "commands", "secret"), 0o000);
      await chmod(runnerDir, 0o755);
      // Verify the permission really bites for nobody before asserting.
      // Note: `ls` exits 2 (not 0) when it cannot list the directory —
      // that nonzero status IS the expected proof, so availability is
      // judged by the "Permission denied" output, not by exit code.
      const probe = spawnSync(
        "su",
        [
          "nobody",
          "-s",
          "/bin/sh",
          "-c",
          `ls ${path.join(fixtureDir, ".opencode", "commands", "secret")} 2>&1`,
        ],
        { encoding: "utf8", timeout: 30_000 },
      );
      if (probe.error !== undefined) {
        // `su` itself is unavailable in this environment: the classifier
        // unit tests above still cover the logic. Skip, do not fail.
        console.warn(
          `FIX-R3-02 nobody probe unavailable (error ${probe.error.message}); skipping unreadable-dir subprocess case`,
        );
        return;
      }
      const probeOutput = probe.stdout + probe.stderr;
      if (!probeOutput.includes("Permission denied")) {
        if (probe.status === 0) {
          // ls succeeded: the permission does NOT bite here (the test's
          // premise is broken), so a pass would be meaningless — fail
          // loudly instead of silently skipping.
          throw new Error(
            `FIX-R3-02 premise broken: nobody could list the mode-000 directory (probe output: ${JSON.stringify(probeOutput)})`,
          );
        }
        console.warn(
          `FIX-R3-02 nobody probe inconclusive (status ${probe.status}, output ${JSON.stringify(probeOutput)}); skipping unreadable-dir subprocess case`,
        );
        return;
      }
      // `cd /tmp` first: without it, node walks up from the inherited
      // working directory (the repo) to /home/hatch/package.json, which
      // nobody cannot read, and dies before running anything.
      const result = spawnSync(
        "su",
        [
          "nobody",
          "-s",
          "/bin/sh",
          "-c",
          `cd /tmp && node ${path.join(runnerDir, "node_modules", "tsx", "dist", "cli.mjs")} ` +
            `${path.join(runnerDir, "runner.mjs")} ${fixtureDir}`,
        ],
        { encoding: "utf8", timeout: 60_000 },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      const scanned = JSON.parse(result.stdout) as {
        custom: string;
        names: string[];
      };
      expect(scanned.custom).toBe("partial");
      expect(scanned.names).toContain("visible");
      expect(scanned.names).not.toContain("secret/hidden");
    } finally {
      // Restore the mode so the temp tree can be removed.
      try {
        await chmod(
          path.join(fixtureDir, ".opencode", "commands", "secret"),
          0o755,
        );
      } catch {
        // Already removed or never created.
      }
      await rm(base, { recursive: true, force: true });
    }
  });
});
