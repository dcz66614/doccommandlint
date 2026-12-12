/**
 * P043 T003 — Markdown (.md) parsing tests.
 *
 * Fixture: tests/docs/markdown/fixtures/basic.md
 *
 * ```md
 *  1  # Viewing background shells
 *  2
 *  3  Run `/shells` to open the background shell list.
 *  4
 *  5  ```bash
 *  6  gemini --help
 *  7  gemini config list
 *  8  ```
 *  9
 * 10  See the [command reference](./commands.md#shells) for details.
 * 11
 * 12  ## Sub heading
 * 13
 * 14  | Command | Status |
 * 15  | ------- | ------ |
 * 16  | `gemini --help` | ok |
 * ```
 */

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  documentKindForFile,
  isSupportedDocumentFile,
  parseDocument,
  parseDocumentFile,
} from "../../../src/docs/markdown.js";

const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

describe("parseDocumentFile: basic.md", () => {
  it("parses headings, inline code, fenced code and links in order", async () => {
    const doc = await parseDocumentFile(fixture("basic.md"));

    expect(doc.file).toBe(fixture("basic.md"));
    expect(doc.kind).toBe("markdown");
    expect(doc.degraded).toBe(false);
    expect(doc.unsupported).toEqual([]);
    expect(doc.nodes.map((n) => n.kind)).toEqual([
      "heading",
      "inlineCode",
      "code",
      "link",
      "heading",
      "inlineCode",
    ]);
  });

  it("reports the level-1 heading with exact position and text", async () => {
    const doc = await parseDocumentFile(fixture("basic.md"));
    const heading = doc.nodes[0];
    expect(heading.kind).toBe("heading");
    if (heading.kind !== "heading") throw new Error("unreachable");
    expect(heading.depth).toBe(1);
    expect(heading.text).toBe("Viewing background shells");
    expect(heading.start).toEqual({ line: 1, column: 1, offset: 0 });
    expect(heading.end).toEqual({ line: 1, column: 28, offset: 27 });
    expect(heading.raw).toBe("# Viewing background shells");
  });

  it("reports the inline code span with exact position", async () => {
    const doc = await parseDocumentFile(fixture("basic.md"));
    const inlineCode = doc.nodes[1];
    expect(inlineCode.kind).toBe("inlineCode");
    if (inlineCode.kind !== "inlineCode") throw new Error("unreachable");
    expect(inlineCode.value).toBe("/shells");
    expect(inlineCode.start).toEqual({ line: 3, column: 5, offset: 33 });
    expect(inlineCode.end).toEqual({ line: 3, column: 14, offset: 42 });
    expect(inlineCode.raw).toBe("`/shells`");
  });

  it("reports the fenced code block with language, value and position", async () => {
    const doc = await parseDocumentFile(fixture("basic.md"));
    const code = doc.nodes[2];
    expect(code.kind).toBe("code");
    if (code.kind !== "code") throw new Error("unreachable");
    expect(code.lang).toBe("bash");
    expect(code.meta).toBeNull();
    expect(code.value).toBe("gemini --help\ngemini config list");
    expect(code.start).toEqual({ line: 5, column: 1, offset: 79 });
    expect(code.end).toEqual({ line: 8, column: 4, offset: 123 });
    expect(code.raw).toBe(
      "```bash\ngemini --help\ngemini config list\n```",
    );
  });

  it("reports the link with url, fragment and exact position", async () => {
    const doc = await parseDocumentFile(fixture("basic.md"));
    const link = doc.nodes[3];
    expect(link.kind).toBe("link");
    if (link.kind !== "link") throw new Error("unreachable");
    expect(link.url).toBe("./commands.md#shells");
    expect(link.title).toBeNull();
    expect(link.text).toBe("command reference");
    expect(link.start).toEqual({ line: 10, column: 9, offset: 133 });
    expect(link.end).toEqual({ line: 10, column: 50, offset: 174 });
    expect(link.raw).toBe("[command reference](./commands.md#shells)");
  });

  it("reports the level-2 heading and the GFM table inline code", async () => {
    const doc = await parseDocumentFile(fixture("basic.md"));
    const heading = doc.nodes[4];
    expect(heading.kind).toBe("heading");
    if (heading.kind !== "heading") throw new Error("unreachable");
    expect(heading.depth).toBe(2);
    expect(heading.text).toBe("Sub heading");
    expect(heading.start).toEqual({ line: 12, column: 1, offset: 189 });
    expect(heading.end).toEqual({ line: 12, column: 15, offset: 203 });

    const tableCode = doc.nodes[5];
    expect(tableCode.kind).toBe("inlineCode");
    if (tableCode.kind !== "inlineCode") throw new Error("unreachable");
    expect(tableCode.value).toBe("gemini --help");
    expect(tableCode.start.line).toBe(16);
  });

  it("exposes the full mdast root for tree walking", async () => {
    const doc = await parseDocumentFile(fixture("basic.md"));
    expect(doc.root.type).toBe("root");
    expect(doc.root.children.length).toBeGreaterThan(0);
    expect(doc.root.children[0]?.type).toBe("heading");
  });
});

describe("parseDocument: inline Markdown sources", () => {
  it("parses an empty document to zero nodes", () => {
    const doc = parseDocument("", "empty.md");
    expect(doc.kind).toBe("markdown");
    expect(doc.nodes).toEqual([]);
    expect(doc.unsupported).toEqual([]);
    expect(doc.degraded).toBe(false);
    expect(doc.root.children).toEqual([]);
  });

  it("parses a whitespace-only document to zero nodes", () => {
    const doc = parseDocument("  \n\n", "blank.md");
    expect(doc.nodes).toEqual([]);
    expect(doc.unsupported).toEqual([]);
  });

  it("keeps fence meta separate from the language", () => {
    const doc = parseDocument(
      '```bash title="demo"\ngemini --help\n```\n',
      "meta.md",
    );
    expect(doc.nodes).toHaveLength(1);
    const code = doc.nodes[0];
    expect(code.kind).toBe("code");
    if (code.kind !== "code") throw new Error("unreachable");
    expect(code.lang).toBe("bash");
    expect(code.meta).toBe('title="demo"');
    expect(code.value).toBe("gemini --help");
  });

  it("reports an unlanguaged fence with null lang and meta", () => {
    const doc = parseDocument("```\nplain\n```\n", "plain.md");
    const code = doc.nodes[0];
    expect(code.kind).toBe("code");
    if (code.kind !== "code") throw new Error("unreachable");
    expect(code.lang).toBeNull();
    expect(code.meta).toBeNull();
    expect(code.value).toBe("plain");
  });

  it("reads the link title when present", () => {
    const doc = parseDocument('[guide](docs.md "User guide")\n', "t.md");
    const link = doc.nodes[0];
    expect(link.kind).toBe("link");
    if (link.kind !== "link") throw new Error("unreachable");
    expect(link.url).toBe("docs.md");
    expect(link.title).toBe("User guide");
    expect(link.text).toBe("guide");
  });

  it("includes inline code inside heading text", () => {
    const doc = parseDocument("# Run `gemini` now\n", "h.md");
    const heading = doc.nodes[0];
    expect(heading.kind).toBe("heading");
    if (heading.kind !== "heading") throw new Error("unreachable");
    expect(heading.text).toBe("Run gemini now");
    // The inline code span itself is also a node.
    expect(doc.nodes).toHaveLength(2);
    expect(doc.nodes[1]?.kind).toBe("inlineCode");
  });

  it("treats JSX-looking text in .md as plain HTML, not MDX", () => {
    const doc = parseDocument("<div>hi</div>\n\n`x`\n", "jsx.md");
    expect(doc.unsupported).toEqual([]);
    expect(doc.degraded).toBe(false);
    expect(doc.nodes.map((n) => n.kind)).toEqual(["inlineCode"]);
  });

  it("distinguishes headings of every depth", () => {
    const source = ["# one", "## two", "### three", "#### four"].join("\n");
    const doc = parseDocument(source, "depths.md");
    expect(doc.nodes.map((n) => n.kind)).toEqual([
      "heading",
      "heading",
      "heading",
      "heading",
    ]);
    expect(
      doc.nodes.map((n) => (n.kind === "heading" ? n.depth : null)),
    ).toEqual([1, 2, 3, 4]);
  });
});

describe("document kind detection", () => {
  it("maps .md and .mdx (case-insensitive) and rejects the rest", () => {
    expect(documentKindForFile("a.md")).toBe("markdown");
    expect(documentKindForFile("a.MD")).toBe("markdown");
    expect(documentKindForFile("a.mdx")).toBe("mdx");
    expect(documentKindForFile("a.MDX")).toBe("mdx");
    expect(documentKindForFile("a.txt")).toBeNull();
    expect(documentKindForFile("a")).toBeNull();
    expect(isSupportedDocumentFile("a.md")).toBe(true);
    expect(isSupportedDocumentFile("a.mdx")).toBe(true);
    expect(isSupportedDocumentFile("a.txt")).toBe(false);
  });

  it("throws on an unsupported extension instead of guessing", () => {
    expect(() => parseDocument("# hi\n", "notes.txt")).toThrow(
      /unsupported document file: notes\.txt/,
    );
  });
});
