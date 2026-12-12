/**
 * P043 T009 — CLI tests.
 *
 * Covers `src/cli/index.ts` + `src/cli/scan.ts` (PROJECT_BOOK.md
 * §4.2, IMPLEMENTATION_PLAN.md §5 T009): `scan` runs the full
 * pipeline (config → extract → registry → compare → report), the
 * `--format` / `--out` combinations, `registry validate`, and the
 * fixed exit codes 0/1/2/3, verified by spawning the real CLI through
 * tsx so the exit code is the process exit code, not a unit-test
 * return value.
 */

import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFormats, ScanFailure } from "../../src/cli/scan.js";
import { parseReport } from "../../src/config/index.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const TSX_CLI = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const CLI_ENTRY = path.join(REPO_ROOT, "src", "cli", "index.ts");

/** Run the real CLI in `cwd` and return its exit code and outputs.
 * Each call spawns node + tsx (~1.5s alone, over 5s under a loaded
 * full run), so the describe blocks below carry { timeout: 30_000 };
 * the 5s Vitest default times these tests out when the VM is busy. */
function runCli(cwd: string, args: string[]) {
  const result = spawnSync(
    process.execPath,
    [TSX_CLI, CLI_ENTRY, ...args],
    { cwd, encoding: "utf8", timeout: 60_000 },
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function completeManifest(): Record<string, unknown> {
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
        sourceKind: "manifest",
        completeness: "complete",
        sourcePath: "registry.json",
      },
      {
        targetId: "gemini",
        kind: "cli-command",
        path: ["config", "list"],
        aliases: ["cfg"],
        options: [{ long: "json", scopePath: ["config", "list"] }],
        sourceKind: "manifest",
        completeness: "complete",
        sourcePath: "registry.json",
      },
      {
        targetId: "gemini",
        kind: "slash-command",
        path: ["help"],
        aliases: ["?"],
        options: [],
        sourceKind: "manifest",
        completeness: "complete",
        sourcePath: "registry.json",
      },
    ],
    sources: [{ kind: "manifest", path: "registry.json" }],
  };
}

function partialManifest(): Record<string, unknown> {
  const manifest = completeManifest();
  manifest.completeness = "partial";
  manifest.commands = [
    (manifest.commands as Record<string, unknown>[])[0] as Record<
      string,
      unknown
    >,
  ];
  return manifest;
}

interface ProjectOptions {
  manifest?: Record<string, unknown>;
  manifestFile?: string;
  config?: Record<string, unknown>;
  docs?: Record<string, string>;
}

async function makeProject(options: ProjectOptions = {}): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "dcl-t009-"));
  const manifestFile = options.manifestFile ?? "registry.json";
  if (options.manifest !== undefined) {
    await writeFile(
      path.join(dir, manifestFile),
      `${JSON.stringify(options.manifest, null, 2)}\n`,
      "utf8",
    );
  }
  const config =
    options.config ??
    ({
      schemaVersion: 1,
      documents: ["docs/**/*.md"],
      targets: [
        {
          id: "gemini",
          executable: "gemini",
          adapter: "generic",
          registryManifest: manifestFile,
        },
      ],
      anchors: { enabled: false },
      suppressions: [],
    } as Record<string, unknown>);
  await writeFile(
    path.join(dir, ".doccommandlint.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );
  const docs =
    options.docs ??
    ({
      "docs/guide.md":
        "# Guide\n\n```bash\ngemini --help\ngemini config list\n```\n\nRun `/help` to see help.\n",
    } as Record<string, string>);
  for (const [rel, text] of Object.entries(docs)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, "utf8");
  }
  return dir;
}

describe("parseFormats", () => {
  it("parses a single format", () => {
    expect(parseFormats("json")).toEqual(["json"]);
  }, 60_000);

  it("parses comma-separated formats and de-duplicates", () => {
    expect(parseFormats("table,json,html,json")).toEqual([
      "table",
      "json",
      "html",
    ]);
  }, 60_000);

  it("rejects an unknown format with exit 2", () => {
    try {
      parseFormats("pdf");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ScanFailure);
      expect((error as ScanFailure).exitCode).toBe(2);
    }
  }, 60_000);

  it("rejects an empty format list with exit 2", () => {
    try {
      parseFormats("");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ScanFailure);
      expect((error as ScanFailure).exitCode).toBe(2);
    }
  }, 60_000);
});

describe("scan — exit code 0: clean scan", { timeout: 30_000 }, () => {
  it("exits 0, prints the table summary, and reports no errors", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("doccommandlint: 1 file(s)");
    expect(result.stdout).toContain("0 error(s)");
    expect(result.stdout).toContain("No deterministic errors found.");
    expect(result.stderr).toBe("");
  }, 60_000);

  it("does not exit 1 for UNVERIFIABLE items (partial registry)", async () => {
    const dir = await makeProject({
      manifest: partialManifest(),
      docs: {
        "docs/guide.md":
          "# Guide\n\nRun `/shells` to open the background shell list.\n",
      },
    });
    const result = runCli(dir, ["scan", "--format", "json"]);
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout) as unknown;
    expect(parseReport(report).ok).toBe(true);
    expect(result.stdout).toContain("DCL-REGISTRY-INCOMPLETE");
  }, 60_000);

  it("warnings do not cause exit 1 (missing anchor)", async () => {
    const dir = await makeProject({
      manifest: completeManifest(),
      config: {
        schemaVersion: 1,
        documents: ["docs/**/*.md"],
        targets: [
          {
            id: "gemini",
            executable: "gemini",
            adapter: "generic",
            registryManifest: "registry.json",
          },
        ],
        anchors: { enabled: true },
        suppressions: [],
      },
      docs: {
        "docs/guide.md":
          "# Guide\n\nSee [missing](#no-such-heading).\n\n```bash\ngemini --help\n```\n",
      },
    });
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("DCL-ANCHOR-MISSING");
  }, 60_000);
});

describe("scan — exit code 1: deterministic errors", { timeout: 30_000 }, () => {
  it("exits 1 for an unknown slash command and an unknown subcommand", async () => {
    const dir = await makeProject({
      manifest: completeManifest(),
      docs: {
        "docs/tutorial.md":
          "## Viewing background shells\n\nRun `/shells` to open the background shell list.\n\n```bash\ngemini bogus-cmd\n```\n",
      },
    });
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("DCL-SLASH-UNKNOWN");
    expect(result.stdout).toContain("docs/tutorial.md:3:6");
    expect(result.stdout).toContain("DCL-CMD-UNKNOWN");
    expect(result.stdout).toContain("Found 2 deterministic error(s).");
  }, 60_000);

  it("exits 1 for an unknown option in a known command scope", async () => {
    const dir = await makeProject({
      manifest: completeManifest(),
      docs: {
        "docs/guide.md": "# Guide\n\n```bash\ngemini --bogus\n```\n",
      },
    });
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("DCL-OPTION-UNKNOWN");
  }, 60_000);
});

describe("scan — exit code 2: invalid config / input / schema", { timeout: 30_000 }, () => {
  it("exits 2 when no config file exists", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-t009-"));
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("invalid config");
  }, 60_000);

  it("exits 2 when the config schema is invalid", async () => {
    const dir = await makeProject({
      config: {
        schemaVersion: 2,
        documents: ["docs/**/*.md"],
        targets: [],
        anchors: { enabled: false },
        suppressions: [],
      },
    });
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("invalid config");
  }, 60_000);

  it("exits 2 when no documents match", async () => {
    const dir = await makeProject({ manifest: completeManifest(), docs: {} });
    const result = runCli(dir, ["scan", "does-not-exist.md"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("no such file or directory");
  }, 60_000);

  it("exits 2 for an unknown --format value", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, ["scan", "--format", "pdf"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown report format");
  }, 60_000);

  it("exits 2 for html without --out", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, ["scan", "--format", "html"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--format html requires --out");
  }, 60_000);

  it("exits 2 for an unknown option", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, ["scan", "--nope"]);
    expect(result.status).toBe(2);
  }, 60_000);
});

describe("scan — exit code 3: registry unavailable", { timeout: 30_000 }, () => {
  it("exits 3 when the registry manifest cannot be read", async () => {
    const dir = await makeProject({
      manifest: undefined,
      config: {
        schemaVersion: 1,
        documents: ["docs/**/*.md"],
        targets: [
          {
            id: "gemini",
            executable: "gemini",
            adapter: "generic",
            registryManifest: "missing-registry.json",
          },
        ],
        anchors: { enabled: false },
        suppressions: [],
      },
    });
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("cannot read registry manifest");
  }, 60_000);

  it("exits 3 when a help snapshot cannot be read", async () => {
    const dir = await makeProject({
      manifest: undefined,
      config: {
        schemaVersion: 1,
        documents: ["docs/**/*.md"],
        targets: [
          {
            id: "gemini",
            executable: "gemini",
            adapter: "generic",
            helpSnapshot: "missing-help.txt",
          },
        ],
        anchors: { enabled: false },
        suppressions: [],
      },
    });
    const result = runCli(dir, ["scan"]);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("cannot read help snapshot");
  }, 60_000);
});

describe("scan — JSON output", { timeout: 30_000 }, () => {
  it("writes --format json --out <path> and the file validates", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, [
      "scan",
      "--format",
      "json",
      "--out",
      "artifacts/doccommandlint.json",
    ]);
    expect(result.status).toBe(0);
    const outFile = path.join(dir, "artifacts", "doccommandlint.json");
    expect(await exists(outFile)).toBe(true);
    const report = JSON.parse(await readFile(outFile, "utf8")) as unknown;
    expect(parseReport(report).ok).toBe(true);
    // No absolute path from the temp dir may leak into the report.
    expect(await readFile(outFile, "utf8")).not.toContain(dir);
  }, 60_000);

  it("prints JSON to stdout when --format json has no --out", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, ["scan", "--format", "json"]);
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout) as unknown;
    expect(parseReport(report).ok).toBe(true);
  }, 60_000);

  it("scans explicit CLI paths instead of the config globs", async () => {
    const dir = await makeProject({
      manifest: completeManifest(),
      docs: {
        "docs/guide.md": "# Guide\n\n```bash\ngemini --help\n```\n",
        "other/notes.md": "# Notes\n\nRun `/shells`.\n",
      },
    });
    const result = runCli(dir, ["scan", "--format", "json", "other/notes.md"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("DCL-SLASH-UNKNOWN");
    expect(result.stdout).not.toContain("guide.md");
  }, 60_000);
});

describe("scan — table,json,html --out <dir>", { timeout: 30_000 }, () => {
  it("writes doccommandlint.json and report.html into the directory", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, [
      "scan",
      "--format",
      "table,json,html",
      "--out",
      "artifacts/doccommandlint",
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("doccommandlint: 1 file(s)");
    const jsonFile = path.join(
      dir,
      "artifacts",
      "doccommandlint",
      "doccommandlint.json",
    );
    const htmlFile = path.join(
      dir,
      "artifacts",
      "doccommandlint",
      "report.html",
    );
    expect(await exists(jsonFile)).toBe(true);
    expect(await exists(htmlFile)).toBe(true);
    expect(parseReport(JSON.parse(await readFile(jsonFile, "utf8"))).ok).toBe(
      true,
    );
    const html = await readFile(htmlFile, "utf8");
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
  }, 60_000);
});

describe("registry validate", { timeout: 30_000 }, () => {
  it("exits 0 for a valid manifest", async () => {
    const dir = await makeProject({ manifest: completeManifest() });
    const result = runCli(dir, ["registry", "validate", "registry.json"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('valid registry: target "gemini"');
    expect(result.stdout).toContain("3 command(s)");
    expect(result.stdout).toContain("completeness complete");
  }, 60_000);

  it("exits 2 for a schema-invalid manifest", async () => {
    const dir = await makeProject({
      manifest: {
        schemaVersion: 1,
        targetId: "gemini",
        completeness: "full",
        commands: [],
        sources: [],
      },
    });
    const result = runCli(dir, ["registry", "validate", "registry.json"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("invalid registry");
  }, 60_000);

  it("exits 3 for a missing manifest file", async () => {
    const dir = await makeProject({ manifest: undefined });
    const result = runCli(dir, [
      "registry",
      "validate",
      "missing-registry.json",
    ]);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("invalid registry");
  }, 60_000);
});

describe("scan — help snapshot registry source", { timeout: 30_000 }, () => {
  it("loads a target registry from a --help snapshot", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-t009-"));
    await writeFile(
      path.join(dir, ".doccommandlint.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          documents: ["docs/**/*.md"],
          targets: [
            {
              id: "gemini",
              executable: "gemini",
              adapter: "generic",
              helpSnapshot: "fixtures/gemini-help.txt",
            },
          ],
          anchors: { enabled: false },
          suppressions: [],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await mkdir(path.join(dir, "docs", "x"), { recursive: true }).catch(
      () => undefined,
    );
    await mkdir(path.join(dir, "fixtures"), { recursive: true });
    await writeFile(
      path.join(dir, "fixtures", "gemini-help.txt"),
      "Usage: gemini [options] [command]\n\nOptions:\n  -h, --help  Show help\n\nCommands:\n  config  Manage config\n",
      "utf8",
    );
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(
      path.join(dir, "docs", "guide.md"),
      "# Guide\n\n```bash\ngemini --help\ngemini config\n```\n",
      "utf8",
    );
    const result = runCli(dir, ["scan", "--format", "json"]);
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout) as unknown;
    expect(parseReport(report).ok).toBe(true);
  }, 60_000);
});
