/**
 * P043 T002 — config contract tests.
 *
 * Covers the `doccommandlint.config/v1` contract: a legal config passes,
 * and the failure modes from the T002 completion definition are rejected:
 * missing targets, illegal values, and illegal suppressions.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  computeConfigHash,
  loadConfigFile,
  parseConfig,
  type DocCommandLintConfig,
} from "../../src/config/index.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

/** Minimal legal config (PROJECT_BOOK.md §6.1 shape, one target). */
function validConfig(): DocCommandLintConfig {
  return {
    schemaVersion: 1,
    documents: ["README.md", "docs/**/*.md"],
    targets: [
      {
        id: "gemini",
        executable: "gemini",
        aliases: ["gemini"],
        adapter: "gemini",
        sourceRoot: ".",
        helpSnapshot: "fixtures/gemini-help.txt",
        probeHelp: false,
      },
    ],
    anchors: { enabled: true, scope: "repository" },
    suppressions: [],
  };
}

describe("parseConfig — legal configs", () => {
  it("accepts a minimal legal config", () => {
    const result = parseConfig(validConfig());
    expect(result.ok).toBe(true);
  });

  it("accepts probeHelp omitted (defaults to off)", () => {
    const config = validConfig();
    delete config.targets[0].probeHelp;
    expect(parseConfig(config).ok).toBe(true);
  });

  it("accepts probeHelp with an absolute path and fixed --help args", () => {
    const config = validConfig();
    config.targets[0].probeHelp = {
      enabled: true,
      executablePath: "/usr/local/bin/gemini",
      fixedArgs: ["--help"],
    };
    expect(parseConfig(config).ok).toBe(true);
  });

  it("accepts a suppression with a selector and a reason", () => {
    const config = validConfig();
    config.suppressions = [
      {
        ruleId: "DCL-SLASH-UNKNOWN",
        file: "docs/legacy.md",
        reference: "/shells",
        reason: "Historical example, kept intentionally.",
      },
    ];
    expect(parseConfig(config).ok).toBe(true);
  });

  it("accepts the committed .doccommandlint.example.json", async () => {
    const result = await loadConfigFile(
      path.join(repoRoot, ".doccommandlint.example.json"),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.targets.map((t) => t.id)).toEqual([
        "gemini",
        "opencode",
      ]);
      expect(
        result.value.targets.every((t) => t.probeHelp === false),
      ).toBe(true);
    }
  });
});

describe("parseConfig — missing targets", () => {
  it("rejects a config with no targets field", () => {
    const config = validConfig() as unknown as Record<string, unknown>;
    delete config.targets;
    const result = parseConfig(config);
    expect(result.ok).toBe(false);
  });

  it("rejects a config with an empty targets array", () => {
    const config = validConfig();
    config.targets = [];
    const result = parseConfig(config);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/targets/);
    }
  });

  it("rejects a target with an empty id", () => {
    const config = validConfig();
    config.targets[0].id = "";
    expect(parseConfig(config).ok).toBe(false);
  });
});

describe("parseConfig — other illegal values", () => {
  it("rejects a config with no documents field", () => {
    const config = validConfig() as unknown as Record<string, unknown>;
    delete config.documents;
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects an empty documents array", () => {
    const config = validConfig();
    config.documents = [];
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects schemaVersion other than 1", () => {
    const config = validConfig() as unknown as Record<string, unknown>;
    config.schemaVersion = 2;
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects an unknown adapter", () => {
    const config = validConfig();
    (config.targets[0] as unknown as Record<string, unknown>).adapter = "vscode";
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects anchors without enabled", () => {
    const config = validConfig();
    (config as unknown as Record<string, unknown>).anchors = { scope: "repository" };
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects an unknown anchors scope", () => {
    const config = validConfig();
    (config.anchors as unknown as Record<string, unknown>).scope = "workspace";
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects unknown top-level fields (frozen schema)", () => {
    const config = validConfig() as unknown as Record<string, unknown>;
    config.extraField = true;
    const result = parseConfig(config);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/extraField/);
    }
  });

  it("rejects unknown target fields (frozen schema)", () => {
    const config = validConfig();
    (config.targets[0] as unknown as Record<string, unknown>).timeout = 30;
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects a helpSnapshots entry with an empty commandPath", () => {
    const config = validConfig();
    config.targets[0].helpSnapshots = [{ commandPath: [], path: "x.txt" }];
    expect(parseConfig(config).ok).toBe(false);
  });
});

describe("parseConfig — probeHelp safety", () => {
  it("rejects probeHelp with a relative executable path", () => {
    const config = validConfig();
    config.targets[0].probeHelp = {
      enabled: true,
      executablePath: "bin/gemini",
      fixedArgs: ["--help"],
    };
    const result = parseConfig(config);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/absolute/);
    }
  });

  it("rejects probeHelp with enabled: false as an object", () => {
    const config = validConfig();
    (config.targets[0] as unknown as Record<string, unknown>).probeHelp = {
      enabled: false,
      executablePath: "/usr/local/bin/gemini",
      fixedArgs: ["--help"],
    };
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects probeHelp with fixedArgs other than exactly [--help]", () => {
    const config = validConfig();
    (config.targets[0] as unknown as Record<string, unknown>).probeHelp = {
      enabled: true,
      executablePath: "/usr/local/bin/gemini",
      fixedArgs: ["--version"],
    };
    expect(parseConfig(config).ok).toBe(false);
  });
});

describe("parseConfig — illegal suppressions", () => {
  it("rejects a suppression without a reason", () => {
    const config = validConfig();
    config.suppressions = [
      { ruleId: "DCL-SLASH-UNKNOWN" } as never,
    ];
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects a suppression with an empty reason", () => {
    const config = validConfig();
    config.suppressions = [
      { ruleId: "DCL-SLASH-UNKNOWN", reason: "" },
    ];
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects a suppression with a whitespace-only reason", () => {
    const config = validConfig();
    config.suppressions = [{ ruleId: "DCL-SLASH-UNKNOWN", reason: "   " }];
    expect(parseConfig(config).ok).toBe(false);
  });

  it("rejects a suppression with a reason but no selector", () => {
    const config = validConfig();
    config.suppressions = [{ reason: "Suppress everything, trust me." }];
    const result = parseConfig(config);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/at least one/);
    }
  });

  it("rejects a suppression with an unknown ruleId", () => {
    const config = validConfig();
    config.suppressions = [
      { ruleId: "DCL-NOPE", reason: "Not a real rule." } as never,
    ];
    expect(parseConfig(config).ok).toBe(false);
  });
});

describe("loadConfigFile — file errors", () => {
  it("reports a missing file instead of throwing", async () => {
    const result = await loadConfigFile(
      path.join(repoRoot, ".doccommandlint.does-not-exist.json"),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/cannot read/);
    }
  });

  it("reports invalid JSON instead of throwing", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(path.join(tmpdir(), "dcl-config-"));
    const file = path.join(dir, "bad.json");
    await writeFile(file, "{ not json", "utf8");
    const result = await loadConfigFile(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/invalid JSON/);
    }
  });

  it("loads the example file bytes and parses them (no drift)", async () => {
    const text = await readFile(
      path.join(repoRoot, ".doccommandlint.example.json"),
      "utf8",
    );
    const result = parseConfig(JSON.parse(text) as unknown);
    expect(result.ok).toBe(true);
  });
});

describe("computeConfigHash / canonicalJson", () => {
  it("is deterministic and insensitive to key order", () => {
    const a = validConfig();
    const b = {
      suppressions: [],
      anchors: { scope: "repository", enabled: true },
      targets: a.targets,
      documents: a.documents,
      schemaVersion: 1,
    } as unknown as DocCommandLintConfig;
    expect(computeConfigHash(a)).toBe(computeConfigHash(b));
    expect(computeConfigHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when a config value changes", () => {
    const a = validConfig();
    const b = validConfig();
    b.documents = ["README.md"];
    expect(computeConfigHash(a)).not.toBe(computeConfigHash(b));
  });

  it("canonicalJson sorts keys recursively", () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe(
      '{"a":{"c":3,"d":4},"b":1}',
    );
  });
});
