/**
 * P043 T008 — anchor tests.
 *
 * Covers `checkAnchors` (PROJECT_BOOK.md §3.1/§5.5): same-file and
 * cross-file fragments, GitHub slug rules, duplicate headings, external
 * links, unscanned targets, `file` vs `repository` scope, and
 * suppressions.
 */

import { describe, expect, it } from "vitest";
import {
  checkAnchors,
  headingSlugs,
  slugifyHeading,
} from "../../src/docs/anchors.js";
import { parseDocument } from "../../src/docs/markdown.js";
import type { Diagnostic } from "../../src/core/types.js";

function ruleIds(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((d) => d.ruleId);
}

const GUIDE = `# Getting Started

See [the shells section](#viewing-background-shells) and
[the missing one](#no-such-heading).

## Viewing Background Shells

Text.

## Viewing Background Shells

Duplicate heading.

[Cross-file ok](commands.md#shell-commands) and
[cross-file missing](commands.md#nope).
[External](https://example.com/page#frag) and
[no fragment](commands.md) and [top](#).
`;

const COMMANDS = `# Commands

## Shell Commands

Run \`/shells\`.
`;

describe("slugifyHeading", () => {
  it("lower-cases, drops punctuation, spaces become hyphens", () => {
    expect(slugifyHeading("Viewing Background Shells")).toBe(
      "viewing-background-shells",
    );
    expect(slugifyHeading("What's New? (v2.0)")).toBe("whats-new-v20");
    expect(slugifyHeading("  C++ & Rust  ")).toBe("c--rust");
  });

  it("duplicate headings get -1, -2 suffixes in document order", () => {
    const doc = parseDocument(
      "# Dup\n\n## Dup\n\n### Dup\n",
      "docs/a.md",
    );
    expect([...headingSlugs(doc)]).toEqual(["dup", "dup-1", "dup-2"]);
  });
});

describe("checkAnchors — same file", () => {
  it("existing fragment: no diagnostic; missing fragment: warning", () => {
    const doc = parseDocument(GUIDE, "docs/guide.md");
    const diags = checkAnchors([doc, parseDocument(COMMANDS, "docs/commands.md")]);
    expect(diags.filter((d) => d.file === "docs/guide.md")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "DCL-ANCHOR-MISSING",
          severity: "warning",
          reference: "#no-such-heading",
        }),
      ]),
    );
    // The existing fragment and the duplicate-heading link are fine.
    expect(
      diags.some((d) => d.reference === "#viewing-background-shells"),
    ).toBe(false);
  });

  it("missing fragment diagnostic carries file/line/reference and confirmed confidence", () => {
    const doc = parseDocument(
      "# Title\n\n[bad](#missing-frag)\n",
      "docs/a.md",
    );
    const diags = checkAnchors([doc]);
    expect(diags).toHaveLength(1);
    const d = diags[0] as Diagnostic;
    expect(d.ruleId).toBe("DCL-ANCHOR-MISSING");
    expect(d.severity).toBe("warning");
    expect(d.file).toBe("docs/a.md");
    expect(d.line).toBe(3);
    expect(d.reference).toBe("#missing-frag");
    expect(d.confidence).toBe("confirmed");
    expect(d.registryCompleteness).toBe("complete");
    expect(d.message).toContain("missing-frag");
  });

  it("duplicate heading suffix is addressable", () => {
    const doc = parseDocument(
      "# Dup\n\n## Dup\n\n### Dup\n\n[second](#dup-1)\n[third](#dup-2)\n[fourth](#dup-3)\n",
      "docs/a.md",
    );
    const diags = checkAnchors([doc]);
    expect(ruleIds(diags)).toEqual(["DCL-ANCHOR-MISSING"]);
    expect(diags[0]?.reference).toBe("#dup-3");
  });
});

describe("checkAnchors — cross-file and scope", () => {
  it("cross-file fragment is checked in repository scope", () => {
    const docs = [
      parseDocument(GUIDE, "docs/guide.md"),
      parseDocument(COMMANDS, "docs/commands.md"),
    ];
    const diags = checkAnchors(docs);
    expect(
      diags.some((d) => d.reference === "commands.md#shell-commands"),
    ).toBe(false);
    expect(
      diags.some((d) => d.reference === "commands.md#nope"),
    ).toBe(true);
  });

  it("cross-file fragment is skipped in file scope", () => {
    const docs = [
      parseDocument(GUIDE, "docs/guide.md"),
      parseDocument(COMMANDS, "docs/commands.md"),
    ];
    const diags = checkAnchors(docs, { scope: "file" });
    expect(
      diags.some((d) => d.reference === "commands.md#nope"),
    ).toBe(false);
    // Same-file misses are still reported.
    expect(
      diags.some((d) => d.reference === "#no-such-heading"),
    ).toBe(true);
  });

  it("relative ../ path resolves against the linking file", () => {
    const docs = [
      parseDocument(
        "[ok](../../guide.md#getting-started)\n[bad](../../guide.md#nope)\n",
        "docs/deep/nested.md",
      ),
      parseDocument("# Getting Started\n", "guide.md"),
    ];
    const diags = checkAnchors(docs);
    expect(ruleIds(diags)).toEqual(["DCL-ANCHOR-MISSING"]);
    expect(diags[0]?.reference).toBe("../../guide.md#nope");
  });

  it("link to a file that was not scanned is skipped, not reported", () => {
    const doc = parseDocument(
      "[maybe](other.md#something)\n",
      "docs/a.md",
    );
    expect(checkAnchors([doc])).toEqual([]);
  });

  it("external links, fragment-less links and bare # are ignored", () => {
    const doc = parseDocument(
      "[ext](https://example.com/page#frag)\n" +
        "[mail](mailto:a@b.c)\n" +
        "[plain](commands.md)\n" +
        "[top](#)\n" +
        "[img](pic.png#frag)\n",
      "docs/a.md",
    );
    expect(checkAnchors([doc])).toEqual([]);
  });

  it("percent-encoded fragments are decoded before matching", () => {
    const doc = parseDocument(
      "# Café Setup\n\n[ok](#caf%C3%A9-setup)\n",
      "docs/a.md",
    );
    expect(checkAnchors([doc])).toEqual([]);
  });
});

describe("checkAnchors — suppressions", () => {
  it("matching suppression replaces the warning with DCL-IGNORED", () => {
    const doc = parseDocument("# Title\n\n[bad](#missing-frag)\n", "docs/a.md");
    const diags = checkAnchors([doc], {
      suppressions: [
        {
          ruleId: "DCL-ANCHOR-MISSING",
          file: "docs/a.md",
          reason: "Heading lands in a later PR.",
        },
      ],
    });
    expect(ruleIds(diags)).toEqual(["DCL-IGNORED"]);
    expect(diags[0]?.message).toContain("Heading lands in a later PR.");
  });
});
