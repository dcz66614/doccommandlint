/**
 * P043 T005 — explicit registry manifest tests.
 *
 * Covers `parseManifest` / `loadManifestFile` (PROJECT_BOOK.md §3.2
 * source #3, §5.3). The frozen zod contract (`parseRegistry`, T002)
 * already rejects illegal completeness values; these tests cover the
 * semantic invariants the schema cannot express: option scopePath must
 * equal the entry's path, no duplicate entries, entries belong to the
 * registry's target.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandRegistry } from "../../../src/core/types.js";
import {
  loadManifestFile,
  parseManifest,
} from "../../../src/registry/manifest.js";

function validManifest(): CommandRegistry {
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
        sourcePath: "doccommandlint.registry.json",
      },
      {
        targetId: "gemini",
        kind: "cli-command",
        path: ["config", "list"],
        aliases: ["cfg"],
        options: [{ long: "json", scopePath: ["config", "list"] }],
        sourceKind: "manifest",
        completeness: "complete",
        sourcePath: "doccommandlint.registry.json",
      },
      {
        targetId: "gemini",
        kind: "slash-command",
        path: ["shells"],
        aliases: ["bashes"],
        options: [],
        sourceKind: "manifest",
        completeness: "complete",
        sourcePath: "doccommandlint.registry.json",
      },
    ],
    sources: [{ kind: "manifest", path: "doccommandlint.registry.json" }],
  };
}

describe("parseManifest — legal manifests", () => {
  it("accepts a complete manifest", () => {
    expect(parseManifest(validManifest()).ok).toBe(true);
  });

  it("accepts a partial manifest with no sources or commands", () => {
    const manifest = validManifest();
    manifest.completeness = "partial";
    manifest.commands = [];
    manifest.sources = [];
    expect(parseManifest(manifest).ok).toBe(true);
  });

  it("accepts an unknown manifest", () => {
    const manifest = validManifest();
    manifest.completeness = "unknown";
    manifest.commands = [];
    manifest.sources = [];
    expect(parseManifest(manifest).ok).toBe(true);
  });
});

describe("parseManifest — scope and identity invariants", () => {
  it("rejects an option whose scopePath is not its entry's path", () => {
    const manifest = validManifest();
    // The subcommand's --json must not be smuggled onto the root entry.
    manifest.commands[0].options.push({
      long: "json",
      scopePath: ["config", "list"],
    });
    const result = parseManifest(manifest);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/scopePath/);
      expect(result.errors.join(" ")).toMatch(/flattened/);
    }
  });

  it("rejects a root option claimed for a subcommand scope", () => {
    const manifest = validManifest();
    manifest.commands[1].options.push({
      long: "debug",
      scopePath: [],
    });
    expect(parseManifest(manifest).ok).toBe(false);
  });

  it("rejects a duplicate (kind, path) entry", () => {
    const manifest = validManifest();
    manifest.commands.push({ ...manifest.commands[1] });
    const result = parseManifest(manifest);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/duplicate registry entry/);
    }
  });

  it("allows the same path for different kinds", () => {
    const manifest = validManifest();
    manifest.commands.push({
      targetId: "gemini",
      kind: "slash-command",
      path: ["config", "list"],
      aliases: [],
      options: [],
      sourceKind: "manifest",
      completeness: "complete",
    });
    expect(parseManifest(manifest).ok).toBe(true);
  });

  it("rejects an entry whose targetId differs from the registry", () => {
    const manifest = validManifest();
    manifest.commands[1].targetId = "opencode";
    const result = parseManifest(manifest);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/targetId/);
    }
  });

  it("rejects an illegal completeness value (frozen contract)", () => {
    const manifest = validManifest();
    (manifest as unknown as Record<string, unknown>).completeness = "full";
    expect(parseManifest(manifest).ok).toBe(false);
  });

  it("rejects a complete manifest with no sources (frozen contract)", () => {
    const manifest = validManifest();
    manifest.sources = [];
    expect(parseManifest(manifest).ok).toBe(false);
  });
});

describe("loadManifestFile", () => {
  it("round-trips a manifest file from disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-manifest-"));
    const file = path.join(dir, "doccommandlint.registry.json");
    await writeFile(file, JSON.stringify(validManifest()), "utf8");
    const result = await loadManifestFile(file);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.targetId).toBe("gemini");
      expect(result.value.commands).toHaveLength(3);
    }
  });

  it("reports a scope violation from disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-manifest-"));
    const file = path.join(dir, "doccommandlint.registry.json");
    const bad = validManifest();
    bad.commands[0].options.push({
      long: "json",
      scopePath: ["config", "list"],
    });
    await writeFile(file, JSON.stringify(bad), "utf8");
    const result = await loadManifestFile(file);
    expect(result.ok).toBe(false);
  });

  it("reports invalid JSON", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-manifest-"));
    const file = path.join(dir, "doccommandlint.registry.json");
    await writeFile(file, "{not json", "utf8");
    const result = await loadManifestFile(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/invalid JSON/);
    }
  });

  it("reports a missing file", async () => {
    const result = await loadManifestFile(
      path.join(tmpdir(), "dcl-manifest-does-not-exist.json"),
    );
    expect(result.ok).toBe(false);
  });
});
