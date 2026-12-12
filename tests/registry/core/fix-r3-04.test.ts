/**
 * P043 FIX-R3 P2-R3-04 — regression tests for the unified
 * BuiltinCoveragePin (GPT R3 §4.4).
 *
 * The R3 review caught that the pin was inconsistent across the four
 * places that carry it: the TS type had 3 fields, the Zod schema and
 * the actual pin had 5 (tagCommit + tarballSha256), and the normalizer's
 * merge compared only 3 — so two fragments pinned to the same version
 * but different upstream commits/tarballs would merge into a registry
 * that claimed one pin. The fix unifies the TS type with the Zod schema
 * (5 fields) and makes the normalizer compare all 5; a mismatch on any
 * field drops the pin (the merged registry makes no version claim).
 */

import { describe, expect, it } from "vitest";
import { normalizeRegistry } from "../../../src/registry/normalize.js";
import type {
  CommandRegistry,
  RegistryEntry,
  SlashScopeCoverage,
} from "../../../src/core/types.js";

function entry(path: string[]): RegistryEntry {
  return {
    targetId: "opencode",
    kind: "slash-command",
    path,
    aliases: [],
    options: [],
    sourceKind: "opencode-config",
    completeness: "complete",
    scope: "custom",
  };
}

function fragment(
  coverage: SlashScopeCoverage,
): CommandRegistry {
  return {
    schemaVersion: 1,
    targetId: "opencode",
    completeness: "partial",
    commands: [entry(["x"])],
    sources: [{ kind: "opencode-config" }],
    slashScopeCoverage: coverage,
  };
}

const PIN_V250: SlashScopeCoverage["builtinCoverage"] = {
  pinnedVersion: "2.5.0",
  source: "anomalyco/opencode",
  retrieved: "2026-12-10",
  tagCommit: "e6b216fd824d02493c7696e0dd012ddead3e6135",
  tarballSha256:
    "db0a2058e44a694dad241f471f0bbd32944f690b5fd56fe02ea1718c8e8c9adf",
};

function coverageWithPin(
  pin: SlashScopeCoverage["builtinCoverage"],
): SlashScopeCoverage {
  return {
    custom: "complete",
    builtin: "partial",
    knownBuiltinNames: ["plugins"],
    builtinCoverage: pin,
  };
}

describe("FIX-R3 P2-R3-04 — normalizer compares all five pin fields", () => {
  it("keeps the pin when two fragments agree on all five fields", () => {
    const { registry, notes } = normalizeRegistry(
      "opencode",
      [fragment(coverageWithPin(PIN_V250)), fragment(coverageWithPin({ ...PIN_V250 }))],
      { completeness: "partial" },
    );
    expect(registry.slashScopeCoverage?.builtinCoverage).toEqual(PIN_V250);
    expect(notes.join(" ")).not.toMatch(/pin dropped/);
  });

  it("drops the pin when the fragments disagree on tagCommit", () => {
    const other: SlashScopeCoverage["builtinCoverage"] = {
      ...PIN_V250,
      tagCommit: "0000000000000000000000000000000000000000",
    };
    const { registry, notes } = normalizeRegistry(
      "opencode",
      [fragment(coverageWithPin(PIN_V250)), fragment(coverageWithPin(other))],
      { completeness: "partial" },
    );
    expect(registry.slashScopeCoverage?.builtinCoverage).toBeUndefined();
    expect(notes.join(" ")).toMatch(/pin dropped in merge/);
  });

  it("drops the pin when the fragments disagree on tarballSha256", () => {
    const other: SlashScopeCoverage["builtinCoverage"] = {
      ...PIN_V250,
      tarballSha256:
        "0000000000000000000000000000000000000000000000000000000000000000",
    };
    const { registry, notes } = normalizeRegistry(
      "opencode",
      [fragment(coverageWithPin(PIN_V250)), fragment(coverageWithPin(other))],
      { completeness: "partial" },
    );
    expect(registry.slashScopeCoverage?.builtinCoverage).toBeUndefined();
    expect(notes.join(" ")).toMatch(/pin dropped in merge/);
  });

  it("drops the pin when one fragment carries no pin at all", () => {
    const noPin: SlashScopeCoverage = {
      custom: "complete",
      builtin: "partial",
      knownBuiltinNames: ["plugins"],
    };
    const { registry, notes } = normalizeRegistry(
      "opencode",
      [fragment(coverageWithPin(PIN_V250)), fragment(noPin)],
      { completeness: "partial" },
    );
    expect(registry.slashScopeCoverage?.builtinCoverage).toBeUndefined();
    expect(notes.join(" ")).toMatch(/pin dropped in merge/);
  });
});
