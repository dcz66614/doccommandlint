/**
 * P043 T003 — unsupported MDX syntax tests.
 *
 * When the MDX pipeline rejects a document, the parser must NOT fall back
 * to regex-scanning the text. It records an `unsupported` entry (with the
 * parser's line/column) and re-parses the document with the plain
 * Markdown pipeline, so well-formed Markdown parts are still real AST
 * nodes and the result is flagged `degraded: true`.
 *
 * Fixtures:
 * - invalid-expression.mdx: `<Note>hello {/shells}</Note>` — `/shells`
 *   is not a valid JS expression, acorn rejects it.
 * - unclosed-jsx.mdx: a `<div>` with no closing tag.
 */

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseDocument,
  parseDocumentFile,
} from "../../../src/docs/markdown.js";

const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

describe("unsupported MDX: invalid expression", () => {
  it("records an unsupported entry with the parser position", async () => {
    const doc = await parseDocumentFile(fixture("invalid-expression.mdx"));

    expect(doc.kind).toBe("mdx");
    expect(doc.degraded).toBe(true);
    expect(doc.unsupported).toHaveLength(1);
    const [record] = doc.unsupported;
    expect(record?.reason).toBe("mdx-parse-error");
    expect(record?.line).toBe(3);
    expect(record?.column).toBeGreaterThanOrEqual(13);
    expect(record?.message).toContain("Could not parse expression");
    expect(record?.file).toBe(fixture("invalid-expression.mdx"));
  });

  it("still returns the well-formed Markdown parts as real AST nodes", async () => {
    const doc = await parseDocumentFile(fixture("invalid-expression.mdx"));
    const heading = doc.nodes.find((n) => n.kind === "heading");
    expect(heading).toBeDefined();
    if (heading?.kind !== "heading") throw new Error("unreachable");
    expect(heading.text).toBe("Broken expression");
    expect(heading.start.line).toBe(1);
    // The unparseable JSX line yields no MDX nodes and no invented nodes.
    expect(doc.nodes.some((n) => n.kind.startsWith("mdx"))).toBe(false);
  });
});

describe("unsupported MDX: unclosed JSX tag", () => {
  it("records an unsupported entry and degrades", async () => {
    const doc = await parseDocumentFile(fixture("unclosed-jsx.mdx"));

    expect(doc.degraded).toBe(true);
    expect(doc.unsupported).toHaveLength(1);
    const [record] = doc.unsupported;
    expect(record?.reason).toBe("mdx-parse-error");
    expect(record?.message).toContain("closing tag");
    const heading = doc.nodes.find((n) => n.kind === "heading");
    expect(heading).toBeDefined();
    if (heading?.kind !== "heading") throw new Error("unreachable");
    expect(heading.text).toBe("Unclosed");
  });
});

describe("unsupported MDX: inline sources", () => {
  it("degrades a document whose only JSX expression is invalid", () => {
    const doc = parseDocument("# ok\n\n{x + }\n", "bad-expr.mdx");
    expect(doc.degraded).toBe(true);
    expect(doc.unsupported).toHaveLength(1);
    expect(doc.unsupported[0]?.reason).toBe("mdx-parse-error");
    expect(doc.unsupported[0]?.line).toBe(3);
    const heading = doc.nodes.find((n) => n.kind === "heading");
    expect(heading).toBeDefined();
  });

  it("never throws for unparseable document content", () => {
    expect(() => parseDocument("<div>\n", "bad.mdx")).not.toThrow();
    expect(() => parseDocument("{/}\n", "bad2.mdx")).not.toThrow();
    expect(() => parseDocument("", "empty.mdx")).not.toThrow();
  });

  it("parses an empty .mdx document cleanly", async () => {
    const doc = parseDocument("", "empty.mdx");
    expect(doc.kind).toBe("mdx");
    expect(doc.nodes).toEqual([]);
    expect(doc.unsupported).toEqual([]);
    expect(doc.degraded).toBe(false);
  });
});
