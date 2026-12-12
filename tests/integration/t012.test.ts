/**
 * P043 T012 — integration tests.
 *
 * Covers the three T012 wirings (IMPLEMENTATION_PLAN.md §5 T012):
 *
 * 1. Registry barrel: the Gemini and OpenCode adapters are exported
 *    from `src/registry/index.ts` (T006/T007 left the barrel alone).
 * 2. HTML wiring: `runScan` threads real source lines (`snippets`)
 *    and full registry entries (`registryEntries`) into
 *    `renderHtmlReport`, so the HTML snippet pane shows the actual
 *    document line and the evidence pane shows the matched entry
 *    (aliases/options) — without changing the `ScanReport` contract.
 * 3. `probeHelp` default: a config with no `probeHelp` key scans
 *    without probing (the pipeline never spawns; see also
 *    `tests/security/no-exec/`).
 */

import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  GEMINI_COMMANDS_DIR,
  OPENCODE_COMMAND_DIRS,
  OPENCODE_DEFAULT_TARGET_ID,
  commandPathFromCommandFile,
  loadGeminiRegistry,
  loadOpenCodeRegistry,
  parseGeminiSourceFile,
  parseOpenCodeCommandsConfig,
} from "../../src/registry/index.js";
import { runScan, writeScanOutputs } from "../../src/cli/scan.js";

describe("T012 registry barrel", () => {
  it("exports the Gemini adapter", () => {
    expect(typeof loadGeminiRegistry).toBe("function");
    expect(typeof parseGeminiSourceFile).toBe("function");
    expect(GEMINI_COMMANDS_DIR).toBe(
      path.posix.join("packages", "cli", "src", "ui", "commands"),
    );
  });

  it("exports the OpenCode adapter", () => {
    expect(typeof loadOpenCodeRegistry).toBe("function");
    expect(typeof parseOpenCodeCommandsConfig).toBe("function");
    expect(typeof commandPathFromCommandFile).toBe("function");
    expect(OPENCODE_DEFAULT_TARGET_ID).toBe("opencode");
    expect([...OPENCODE_COMMAND_DIRS]).toContain(".opencode/commands");
  });
});

describe("T012 HTML wiring (snippets + registryEntries)", () => {
  it("renders real source lines and matched registry entries", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-t012-"));
    const manifest = {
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
          options: [{ long: "help", short: "h", scopePath: [] }],
          sourceKind: "manifest",
          completeness: "complete",
          sourcePath: "registry.json",
        },
        {
          targetId: "gemini",
          kind: "cli-command",
          path: ["config", "list"],
          aliases: ["cfg-list-alias"],
          options: [{ long: "json", scopePath: ["config", "list"] }],
          sourceKind: "manifest",
          completeness: "complete",
          sourcePath: "registry.json",
        },
      ],
      sources: [{ kind: "manifest", path: "registry.json" }],
    };
    await writeFile(
      path.join(dir, "registry.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
    const config = {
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
      anchors: { enabled: false },
      suppressions: [],
    };
    await writeFile(
      path.join(dir, ".doccommandlint.json"),
      `${JSON.stringify(config, null, 2)}\n`,
      "utf8",
    );
    await mkdir(path.join(dir, "docs"), { recursive: true });
    // The prose around the reference ("to list every setting.")
    // only appears in the HTML if the real source line was wired in;
    // the reference text alone would not contain it. The option
    // `--bogus` is unknown, so this line also yields one
    // DCL-OPTION-UNKNOWN diagnostic whose evidence pane shows the
    // *matched* registry entry (with its alias).
    await writeFile(
      path.join(dir, "docs", "guide.md"),
      "# Guide\n\nRun `gemini config list --bogus` to list every setting.\n",
      "utf8",
    );

    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["html"],
    });
    // One deterministic error (unknown option) → exit 1.
    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.referencesExtracted).toBe(1);
    expect(outcome.report.diagnostics).toHaveLength(1);
    expect(outcome.report.diagnostics[0]?.ruleId).toBe(
      "DCL-OPTION-UNKNOWN",
    );
    // Snippets: keyed "file:line" with the full source line.
    const snippets = outcome.htmlOptions.snippets;
    const line =
      snippets instanceof Map
        ? snippets.get("docs/guide.md:3")
        : (snippets as Record<string, string> | undefined)?.[
            "docs/guide.md:3"
          ];    expect(line).toBe(
      "Run `gemini config list --bogus` to list every setting.",
    );
    // Registry entries: the full loaded entries, not just metadata.
    expect(outcome.htmlOptions.registryEntries?.length).toBe(2);
    expect(
      outcome.htmlOptions.registryEntries?.some((e) =>
        e.aliases.includes("cfg-list-alias"),
      ),
    ).toBe(true);

    const outDir = path.join(dir, "out");
    await writeScanOutputs(
      outcome.report,
      ["html"],
      outDir,
      dir,
      () => undefined,
      outcome.htmlOptions,
    );
    const html = await readFile(path.join(outDir, "report.html"), "utf8");
    // Not the placeholder renderer.
    expect(html).not.toMatch(/Placeholder HTML report/);
    // Real source line in the snippet pane (not just the reference).
    expect(html).toContain("to list every setting.");
    // Matched registry entry evidence (alias only exists on the entry).
    expect(html).toContain("cfg-list-alias");
  });

  it("a config without probeHelp scans without probing", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-t012-"));
    const config = {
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
      anchors: { enabled: false },
      suppressions: [],
    };
    await writeFile(
      path.join(dir, ".doccommandlint.json"),
      `${JSON.stringify(config, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "registry.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        targetId: "gemini",
        completeness: "complete",
        commands: [
          {
            targetId: "gemini",
            kind: "cli-command",
            path: [],
            aliases: [],
            options: [{ long: "help", short: "h", scopePath: [] }],
            sourceKind: "manifest",
            completeness: "complete",
            sourcePath: "registry.json",
          },
        ],
        sources: [{ kind: "manifest", path: "registry.json" }],
      })}\n`,
      "utf8",
    );
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(
      path.join(dir, "docs", "a.md"),
      "# A\n\nRun `gemini --help` for help.\n",
      "utf8",
    );
    // No probeHelp key anywhere: the target config has no probing
    // enabled, and the scan completes on the manifest alone.
    const outcome = await runScan({ cwd: dir, paths: [], formats: ["table"] });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.referencesExtracted).toBe(1);
  });
});
