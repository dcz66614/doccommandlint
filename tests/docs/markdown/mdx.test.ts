/**
 * P043 T003 — MDX (.mdx) parsing tests.
 *
 * Fixture: tests/docs/markdown/fixtures/guide.mdx
 *
 * ```mdx
 *  1  import { Callout } from "./callout.js";
 *  2
 *  3  # MDX guide
 *  4
 *  5  <Callout type="tip">
 *  6  Run `gemini --help` to see options.
 *  7  </Callout>
 *  8
 *  9  Inline <Badge>beta</Badge> label.
 * 10
 * 11  {1 + 2}
 * ```
 *
 * MDX is parsed, never executed: JSX becomes element nodes, `{…}`
 * becomes expression nodes holding source text, and `import` becomes an
 * `mdxjsEsm` node holding source text.
 */

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseDocument,
  parseDocumentFile,
} from "../../../src/docs/markdown.js";

const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

describe("parseDocumentFile: guide.mdx", () => {
  it("distinguishes ESM, heading, JSX flow/text elements and expressions", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));

    expect(doc.kind).toBe("mdx");
    expect(doc.degraded).toBe(false);
    expect(doc.unsupported).toEqual([]);
    expect(doc.nodes.map((n) => n.kind)).toEqual([
      "mdxjsEsm",
      "heading",
      "mdxJsxFlowElement",
      "inlineCode",
      "mdxJsxTextElement",
      "mdxFlowExpression",
    ]);
  });

  it("reports the ESM import as source text with exact position", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));
    const esm = doc.nodes[0];
    expect(esm.kind).toBe("mdxjsEsm");
    if (esm.kind !== "mdxjsEsm") throw new Error("unreachable");
    expect(esm.value).toBe('import { Callout } from "./callout.js";');
    expect(esm.start).toEqual({ line: 1, column: 1, offset: 0 });
    expect(esm.end).toEqual({ line: 1, column: 40, offset: 39 });
    expect(esm.raw).toBe('import { Callout } from "./callout.js";');
  });

  it("reports the heading", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));
    const heading = doc.nodes[1];
    expect(heading.kind).toBe("heading");
    if (heading.kind !== "heading") throw new Error("unreachable");
    expect(heading.depth).toBe(1);
    expect(heading.text).toBe("MDX guide");
    expect(heading.start).toEqual({ line: 3, column: 1, offset: 41 });
    expect(heading.end).toEqual({ line: 3, column: 12, offset: 52 });
  });

  it("reports the JSX flow element with name, attributes and span", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));
    const jsx = doc.nodes[2];
    expect(jsx.kind).toBe("mdxJsxFlowElement");
    if (jsx.kind !== "mdxJsxFlowElement") throw new Error("unreachable");
    expect(jsx.name).toBe("Callout");
    expect(jsx.attributes).toEqual([{ name: "type", value: "tip" }]);
    expect(jsx.start).toEqual({ line: 5, column: 1, offset: 54 });
    expect(jsx.end).toEqual({ line: 7, column: 11, offset: 121 });
    expect(jsx.raw).toBe(
      '<Callout type="tip">\nRun `gemini --help` to see options.\n</Callout>',
    );
  });

  it("still finds inline code inside a JSX block", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));
    const inlineCode = doc.nodes[3];
    expect(inlineCode.kind).toBe("inlineCode");
    if (inlineCode.kind !== "inlineCode") throw new Error("unreachable");
    expect(inlineCode.value).toBe("gemini --help");
    expect(inlineCode.start).toEqual({ line: 6, column: 5, offset: 79 });
    expect(inlineCode.end).toEqual({ line: 6, column: 20, offset: 94 });
  });

  it("reports the inline JSX text element", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));
    const jsx = doc.nodes[4];
    expect(jsx.kind).toBe("mdxJsxTextElement");
    if (jsx.kind !== "mdxJsxTextElement") throw new Error("unreachable");
    expect(jsx.name).toBe("Badge");
    expect(jsx.attributes).toEqual([]);
    expect(jsx.start).toEqual({ line: 9, column: 8, offset: 130 });
    expect(jsx.end).toEqual({ line: 9, column: 27, offset: 149 });
    expect(jsx.raw).toBe("<Badge>beta</Badge>");
  });

  it("reports the flow expression as source text, not a value", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));
    const expr = doc.nodes[5];
    expect(expr.kind).toBe("mdxFlowExpression");
    if (expr.kind !== "mdxFlowExpression") throw new Error("unreachable");
    expect(expr.value).toBe("1 + 2");
    expect(expr.start).toEqual({ line: 11, column: 1, offset: 158 });
    expect(expr.end).toEqual({ line: 11, column: 8, offset: 165 });
    expect(expr.raw).toBe("{1 + 2}");
  });

  it("strips acorn ESTree data from the returned root", async () => {
    const doc = await parseDocumentFile(fixture("guide.mdx"));
    expect(JSON.stringify(doc.root)).not.toContain("estree");
  });
});

describe("parseDocument: MDX is never executed", () => {
  it("keeps an assignment expression as inert source text", async () => {
    const doc = await parseDocumentFile(fixture("noexec.mdx"));

    expect(doc.degraded).toBe(false);
    expect(doc.unsupported).toEqual([]);
    const expr = doc.nodes.find((n) => n.kind === "mdxFlowExpression");
    expect(expr).toBeDefined();
    if (expr?.kind !== "mdxFlowExpression") throw new Error("unreachable");
    expect(expr.value).toBe("globalThis.__dclNoExecProbe = 1");
    // The expression must not have run: the probe global stays unset.
    expect(
      (globalThis as Record<string, unknown>).__dclNoExecProbe,
    ).toBeUndefined();
  });

  it("keeps an import of a missing module as inert source text", async () => {
    const doc = await parseDocumentFile(fixture("noexec.mdx"));
    const esm = doc.nodes.find((n) => n.kind === "mdxjsEsm");
    expect(esm).toBeDefined();
    if (esm?.kind !== "mdxjsEsm") throw new Error("unreachable");
    expect(esm.value).toBe('import { missing } from "./does-not-exist.js";');
  });

  it("records JSX expression attributes as source text", () => {
    const doc = parseDocument(
      "<Note count={items.length}>\nhi\n</Note>\n",
      "attr.mdx",
    );
    expect(doc.unsupported).toEqual([]);
    const jsx = doc.nodes[0];
    expect(jsx.kind).toBe("mdxJsxFlowElement");
    if (jsx.kind !== "mdxJsxFlowElement") throw new Error("unreachable");
    expect(jsx.name).toBe("Note");
    expect(jsx.attributes).toEqual([
      { name: "count", value: "items.length" },
    ]);
  });

  it("reports a JSX fragment with a null name", () => {
    const doc = parseDocument("<>\nfrag\n</>\n", "frag.mdx");
    expect(doc.unsupported).toEqual([]);
    const jsx = doc.nodes[0];
    expect(jsx.kind).toBe("mdxJsxFlowElement");
    if (jsx.kind !== "mdxJsxFlowElement") throw new Error("unreachable");
    expect(jsx.name).toBeNull();
  });

  it("reports an inline expression inside prose", () => {
    const doc = parseDocument("Value: {count} items.\n", "inline-expr.mdx");
    expect(doc.unsupported).toEqual([]);
    const expr = doc.nodes.find((n) => n.kind === "mdxTextExpression");
    expect(expr).toBeDefined();
    if (expr?.kind !== "mdxTextExpression") throw new Error("unreachable");
    expect(expr.value).toBe("count");
    expect(expr.start).toEqual({ line: 1, column: 8, offset: 7 });
    expect(expr.end).toEqual({ line: 1, column: 15, offset: 14 });
  });

  it("parses an export statement as an ESM node", () => {
    const doc = parseDocument('export const x = 1;\n', "export.mdx");
    const esm = doc.nodes[0];
    expect(esm.kind).toBe("mdxjsEsm");
    if (esm.kind !== "mdxjsEsm") throw new Error("unreachable");
    expect(esm.value).toBe("export const x = 1;");
  });
});
