/**
 * P043 FIX-R2 P2-R2-05 — real-upstream-shape Gemini adapter regression
 * (GPT R2 §P2-R2-05).
 *
 * The three new corpus docs (61/62/63) prove the *comparator* on a
 * synthetic complete registry: `/resume save decision-point` is valid
 * there. They do NOT prove the Gemini *adapter* recovers the real
 * upstream `/resume` tree. Real upstream Gemini CLI source composes
 * its command table dynamically — a `.map` over a base list, and
 * `/resume` living in `chatCommand.ts` outside the scanned
 * `packages/cli/src/ui/commands/` directory, referenced into it only
 * by import / re-export. The static adapter cannot recover that
 * tree, and must say so (partial registry → UNVERIFIABLE at scan
 * level) instead of pretending the commands are absent or present.
 *
 * This test replays exactly those two upstream shapes with synthetic
 * files (no upstream source is downloaded or copied):
 *
 * - (a) adapter level: a commands tree with a statically recoverable
 *   `/help`, a `resume.ts` that re-exports `resumeCommand` from
 *   `../chatCommand` (outside the scanned directory), a `dynamic.ts`
 *   that builds its table with `baseCommands.map(...)`, and a
 *   `chatCommand.ts` outside the commands directory that actually
 *   defines `/resume` with `save`/`resume` sub-commands. The adapter
 *   must return `partial`, must NOT list `/resume`, and must record
 *   both gaps in its notes.
 * - (b) scan level: a doc referencing `/resume save decision-point`
 *   and `/resume resume decision-point` against that registry stays
 *   `DCL-REGISTRY-INCOMPLETE` (exit 0), never `DCL-SLASH-UNKNOWN`
 *   and never silently valid; `/help` stays valid.
 * - (c) control: the same doc against a fully static tree (S1
 *   `/resume` with nested `subCommands`) resolves `/resume save
 *   decision-point` as valid — proving the UNVERIFIABLE in (b) comes
 *   from the adapter's coverage gap, not from the comparator refusing
 *   the reference shape.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TargetConfig } from "../../../src/core/types.js";
import {
  GEMINI_COMMANDS_DIR,
  loadGeminiRegistry,
} from "../../../src/registry/adapters/gemini.js";
import { runScan } from "../../../src/cli/scan.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

/**
 * Create a synthetic Gemini source root. Keys are paths relative to
 * the source root (so files can also be placed *outside* the commands
 * directory, e.g. `packages/cli/src/ui/chatCommand.ts`).
 */
async function writeGeminiRoot(
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "dcl-gemini-r205-"));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return root;
}

function target(sourceRoot: string): TargetConfig {
  return {
    id: "gemini",
    executable: "gemini",
    adapter: "gemini",
    sourceRoot,
  };
}

/** The upstream-shaped tree: /resume lives outside the scanned dir. */
function upstreamShapedFiles(): Record<string, string> {
  const commands = GEMINI_COMMANDS_DIR;
  return {
    // Statically recoverable, so the test can tell "found" from "gap".
    [`${commands}/helpCommand.ts`]: `
      export const helpCommand: SlashCommand = {
        name: "help",
        altNames: ["?"],
        description: "Show help",
        action: async () => {},
      };
    `,
    // Cross-file /resume reference: re-exported from chatCommand.ts,
    // which lives OUTSIDE the scanned commands directory.
    [`${commands}/resume.ts`]: `
      export { resumeCommand } from "../chatCommand";
    `,
    // Dynamic .map composition: the table is built at runtime, not
    // from static literals the adapter can read.
    [`${commands}/dynamic.ts`]: `
      import { baseCommands } from "./base";
      export const DYNAMIC_COMMANDS: SlashCommand[] =
        baseCommands.map((c) => ({ ...c, description: c.description }));
    `,
    // The real /resume tree — present upstream, but outside the
    // directory the adapter scans, so it must stay unrecovered.
    "packages/cli/src/ui/chatCommand.ts": `
      export const resumeCommand: SlashCommand = {
        name: "resume",
        description: "Resume a session",
        subCommands: [
          { name: "save", description: "Save checkpoint" },
          { name: "resume", description: "Restore checkpoint" },
        ],
        action: async () => {},
      };
    `,
  };
}

describe("FIX-R2 P2-R2-05 — dynamic upstream shapes stay UNVERIFIABLE", () => {
  it("adapter: /resume is not recovered, registry is partial, both gaps noted", async () => {
    const root = await writeGeminiRoot(upstreamShapedFiles());
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("partial");
    // Only the statically recoverable command is listed.
    expect(registry.commands.map((c) => c.path.join("/"))).toEqual([
      "help",
    ]);
    const notes = registry.sources
      .map((s) => s.detail ?? "")
      .join(" ");
    // Cross-file re-export gap (resume.ts -> ../chatCommand).
    expect(notes).toContain("re-export");
    expect(notes).toContain("outside the scanned commands directory");
    // Dynamic .map gap (dynamic.ts).
    expect(notes).toContain("not a static object literal");
  });

  it("scan: /resume save/resume stay DCL-REGISTRY-INCOMPLETE (exit 0), /help valid", async () => {
    const root = await writeGeminiRoot(upstreamShapedFiles());
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-gemini-r205-scan-"));
    roots.push(dir);
    // The scan runs with cwd=dir; point the gemini target at the
    // synthetic source root with an absolute path.
    const config = {
      schemaVersion: 1,
      documents: ["docs/**/*.md"],
      targets: [
        {
          id: "gemini",
          executable: "gemini",
          adapter: "gemini",
          sourceRoot: root,
          probeHelp: false,
        },
      ],
      anchors: { enabled: false },
      suppressions: [],
    };
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(
      path.join(dir, ".doccommandlint.json"),
      `${JSON.stringify(config, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "docs", "guide.md"),
      "# Guide\n\nRun `/resume save decision-point` to save.\n\nRun `/resume resume decision-point` to restore.\n\nRun `/help` for help.\n",
      "utf8",
    );
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(0);
    const ruleIds = outcome.report.diagnostics.map((d) => d.ruleId);
    expect(ruleIds).toEqual([
      "DCL-REGISTRY-INCOMPLETE",
      "DCL-REGISTRY-INCOMPLETE",
    ]);
    const refs = outcome.report.diagnostics.map((d) => d.reference);
    expect(refs).toEqual([
      "/resume save decision-point",
      "/resume resume decision-point",
    ]);
    for (const diag of outcome.report.diagnostics) {
      expect(diag.severity).toBe("info");
      expect(diag.confidence).toBe("unverifiable");
    }
    // /help produced no diagnostic at all.
    expect(
      outcome.report.diagnostics.some((d) => d.reference === "/help"),
    ).toBe(false);
  });

  it("control: the same references resolve on a fully static /resume tree", async () => {
    const commands = GEMINI_COMMANDS_DIR;
    const root = await writeGeminiRoot({
      [`${commands}/resumeCommand.ts`]: `
        export const resumeCommand: SlashCommand = {
          name: "resume",
          description: "Resume a session",
          subCommands: [
            { name: "save", description: "Save checkpoint" },
            { name: "resume", description: "Restore checkpoint" },
          ],
          action: async () => {},
        };
      `,
    });
    const registry = await loadGeminiRegistry(target(root));
    expect(registry.completeness).toBe("complete");
    expect(registry.commands.map((c) => c.path.join("/"))).toEqual([
      "resume",
      "resume/resume",
      "resume/save",
    ]);

    const dir = await mkdtemp(path.join(tmpdir(), "dcl-gemini-r205-ctl-"));
    roots.push(dir);
    const config = {
      schemaVersion: 1,
      documents: ["docs/**/*.md"],
      targets: [
        {
          id: "gemini",
          executable: "gemini",
          adapter: "gemini",
          sourceRoot: root,
          probeHelp: false,
        },
      ],
      anchors: { enabled: false },
      suppressions: [],
    };
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(
      path.join(dir, ".doccommandlint.json"),
      `${JSON.stringify(config, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "docs", "guide.md"),
      "# Guide\n\nRun `/resume save decision-point` to save.\n\nRun `/resume resume decision-point` to restore.\n",
      "utf8",
    );
    const outcome = await runScan({
      cwd: dir,
      paths: [],
      formats: ["json"],
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.diagnostics).toEqual([]);
  });
});
