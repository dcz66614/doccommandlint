/**
 * P043 DocCommandLint — Markdown/MDX AST parsing (T003).
 *
 * Reads `.md` / `.mdx` documents and produces stable AST nodes with exact
 * 1-based line/column positions, for the extractor (T004) and the
 * diagnostics (T008) to locate command references.
 *
 * Pipeline (PROJECT_BOOK.md §5.1/§5.2):
 *
 * - `.md`  → `unified` + `remark-parse` + `remark-gfm`
 * - `.mdx` → the same, plus `remark-mdx`
 *
 * Safety boundary (PROJECT_BOOK.md §10.1): MDX is *parsed*, never
 * executed. JSX elements become `mdxJsxFlowElement` / `mdxJsxTextElement`
 * nodes, `{...}` becomes `mdxFlowExpression` / `mdxTextExpression` nodes
 * holding the expression *source text*, and `import`/`export` statements
 * become `mdxjsEsm` nodes holding the statement *source text*. Nothing is
 * evaluated, imported, or resolved.
 *
 * Unsupported MDX: when the MDX pipeline rejects a document (e.g. an
 * expression acorn cannot parse, or an unclosed JSX tag), parsing does NOT
 * fall back to regex-scanning the text. Instead the failure is recorded as
 * an {@link UnsupportedSyntax} entry (with the parser's line/column) and
 * the document is re-parsed with the plain Markdown pipeline so the
 * well-formed Markdown parts (headings, code fences, inline code, links)
 * are still available as real AST nodes; the result is flagged
 * `degraded: true` so callers know the MDX constructs were not parsed.
 *
 * This module is T003-owned: it only reads source text and emits nodes.
 * It does not extract commands (T004), touch the registry (T005–T007),
 * or produce diagnostics (T008).
 */

import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { unified, type Processor } from "unified";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

/** `.md` (plain Markdown) or `.mdx` (Markdown + JSX). */
export type DocumentKind = "markdown" | "mdx";

/** File extensions this parser accepts. */
export const SUPPORTED_DOCUMENT_EXTENSIONS: readonly string[] = [
  ".md",
  ".mdx",
];

/** A 1-based source position. `offset` is the 0-based byte offset. */
export interface SourcePosition {
  line: number;
  column: number;
  offset: number;
}

/** A source range: `start` inclusive, `end` exclusive (mdast convention). */
export interface SourceRange {
  start: SourcePosition;
  end: SourcePosition;
}

/**
 * Minimal mdast node shape. Only the fields this module (and its known
 * consumers) rely on are typed; anything else rides on the index
 * signature. `mdast` itself is a transitive dependency of remark-parse,
 * so the tree is described structurally instead of importing it.
 */
export interface MdastNode {
  type: string;
  children?: MdastNode[];
  value?: string;
  position?: {
    start: { line: number; column: number; offset?: number };
    end: { line: number; column: number; offset?: number };
  };
  [key: string]: unknown;
}

/** The mdast root node returned by the parser. */
export interface MdastRoot extends MdastNode {
  type: "root";
  children: MdastNode[];
}

/** One JSX attribute, as written in the source (never evaluated). */
export interface JsxAttribute {
  /** Attribute name; `null` for a spread / expression attribute. */
  name: string | null;
  /**
   * Attribute value: the literal string for `name="value"`, the
   * expression source text for `name={expr}`, `null` for a bare
   * boolean attribute (`<X disabled />`).
   */
  value: string | null;
}

interface DocNodeBase {
  start: SourcePosition;
  end: SourcePosition;
  /** Exact source text covered by the node, when offsets are known. */
  raw: string | null;
}

/** A heading (`# …` … `###### …`). */
export interface HeadingNode extends DocNodeBase {
  kind: "heading";
  /** Heading depth 1–6. */
  depth: number;
  /** Plain text of the heading (text + inline-code values concatenated). */
  text: string;
}

/** A link (`[text](url "title")`, reference-style, or autolink). */
export interface LinkNode extends DocNodeBase {
  kind: "link";
  /** Link destination, e.g. "./commands.md#shells". */
  url: string;
  /** Link title, when present. */
  title: string | null;
  /** Plain text of the link label. */
  text: string;
}

/** An inline code span (`` `code` ``). */
export interface InlineCodeNode extends DocNodeBase {
  kind: "inlineCode";
  value: string;
}

/** A fenced (or indented) code block. */
export interface CodeNode extends DocNodeBase {
  kind: "code";
  /** Fence info string language, e.g. "bash"; absent when unspecified. */
  lang: string | null;
  /** Fence info string remainder after the language, when present. */
  meta: string | null;
  /** Code block content (without the fences). */
  value: string;
}

/** A block-level JSX element (`<Note>…</Note>` on its own block). */
export interface MdxJsxFlowElementNode extends DocNodeBase {
  kind: "mdxJsxFlowElement";
  /** Element name (`"Note"`); `null` for a fragment (`<>…</>`). */
  name: string | null;
  attributes: JsxAttribute[];
}

/** An inline JSX element (`<Badge>beta</Badge>` inside a paragraph). */
export interface MdxJsxTextElementNode extends DocNodeBase {
  kind: "mdxJsxTextElement";
  /** Element name (`"Badge"`); `null` for a fragment (`<>…</>`). */
  name: string | null;
  attributes: JsxAttribute[];
}

/**
 * A block-level MDX expression (`{…}` on its own line). `value` is the
 * expression source text — it is never evaluated.
 */
export interface MdxFlowExpressionNode extends DocNodeBase {
  kind: "mdxFlowExpression";
  value: string;
}

/**
 * An inline MDX expression (`{…}` inside a paragraph or JSX). `value`
 * is the expression source text — it is never evaluated.
 */
export interface MdxTextExpressionNode extends DocNodeBase {
  kind: "mdxTextExpression";
  value: string;
}

/**
 * An MDX ESM statement (`import …` / `export …`). `value` is the
 * statement source text — it is never imported or executed.
 */
export interface MdxjsEsmNode extends DocNodeBase {
  kind: "mdxjsEsm";
  value: string;
}

/**
 * One flattened, stable AST node, in document order. Only the node kinds
 * the extractor and the anchor checker need are flattened here; the full
 * tree is available as `ParsedDocument.root`.
 */
export type DocNode =
  | HeadingNode
  | LinkNode
  | InlineCodeNode
  | CodeNode
  | MdxJsxFlowElementNode
  | MdxJsxTextElementNode
  | MdxFlowExpressionNode
  | MdxTextExpressionNode
  | MdxjsEsmNode;

/**
 * One piece of MDX syntax the parser could not handle. The document is
 * still returned (degraded, see {@link ParsedDocument.degraded}); the
 * record explains what was skipped so a later stage can report
 * `DCL-PARSE-UNSUPPORTED` instead of silently treating the text as
 * Markdown prose.
 */
export interface UnsupportedSyntax {
  /** The file the syntax came from (as passed to the parser). */
  file: string;
  /** 1-based line of the failure, from the parser when available. */
  line: number;
  /** 1-based column of the failure, from the parser when available. */
  column: number;
  /** Machine-readable cause. */
  reason: "mdx-parse-error" | "markdown-parse-error";
  /** The parser's own message (first line). */
  message: string;
}

/**
 * The result of parsing one document.
 *
 * `nodes` is the flattened list of extraction-relevant nodes in document
 * order; `root` is the full mdast tree (with any `data.estree` payloads
 * stripped — expression ESTrees are parse artefacts, not input to later
 * stages). Positions are 1-based line/column, taken verbatim from mdast.
 */
export interface ParsedDocument {
  /** The file path as passed to the parser (not resolved). */
  file: string;
  kind: DocumentKind;
  root: MdastRoot;
  nodes: DocNode[];
  unsupported: UnsupportedSyntax[];
  /**
   * True when the MDX pipeline failed and the document was re-parsed as
   * plain Markdown: MDX constructs in it are unparsed (recorded in
   * `unsupported`), the Markdown parts are real AST nodes.
   */
  degraded: boolean;
}

/* ------------------------------------------------------------------ */
/* Pipelines                                                           */
/* ------------------------------------------------------------------ */

function markdownProcessor(): Processor<MdastRoot, MdastRoot, MdastRoot> {
  return unified()
    .use(remarkParse)
    .use(remarkGfm) as unknown as Processor<MdastRoot, MdastRoot, MdastRoot>;
}

function mdxProcessor(): Processor<MdastRoot, MdastRoot, MdastRoot> {
  return unified()
    .use(remarkParse)
    .use(remarkMdx)
    .use(remarkGfm) as unknown as Processor<MdastRoot, MdastRoot, MdastRoot>;
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

/** File extension (lower-cased) → document kind, or `null` if unsupported. */
export function documentKindForFile(file: string): DocumentKind | null {
  switch (extname(file).toLowerCase()) {
    case ".md":
      return "markdown";
    case ".mdx":
      return "mdx";
    default:
      return null;
  }
}

/** True when the file extension is one this parser accepts. */
export function isSupportedDocumentFile(file: string): boolean {
  return documentKindForFile(file) !== null;
}

/**
 * Parse document source text.
 *
 * The document kind is taken from the file extension of `file`
 * (`.md` → Markdown, `.mdx` → MDX). Throws for any other extension —
 * callers that scan directories should filter with
 * {@link isSupportedDocumentFile} first.
 *
 * Never throws for document *content*: unparseable MDX is recorded in
 * `unsupported` and the document is re-parsed as plain Markdown
 * (`degraded: true`). If even the plain Markdown parse fails, an empty
 * root is returned with a `markdown-parse-error` record.
 */
export function parseDocument(source: string, file: string): ParsedDocument {
  const kind = documentKindForFile(file);
  if (kind === null) {
    throw new Error(
      `unsupported document file: ${file} (expected .md or .mdx)`,
    );
  }

  if (kind === "mdx") {
    try {
      const root = parseWith(mdxProcessor(), source);
      return buildDocument(file, kind, root, source, [], false);
    } catch (error) {
      const unsupported = toUnsupported(file, "mdx-parse-error", error);
      try {
        const root = parseWith(markdownProcessor(), source);
        return buildDocument(file, kind, root, source, [unsupported], true);
      } catch (fallbackError) {
        return buildDocument(
          file,
          kind,
          emptyRoot(),
          source,
          [
            unsupported,
            toUnsupported(file, "markdown-parse-error", fallbackError),
          ],
          true,
        );
      }
    }
  }

  try {
    const root = parseWith(markdownProcessor(), source);
    return buildDocument(file, kind, root, source, [], false);
  } catch (error) {
    return buildDocument(
      file,
      kind,
      emptyRoot(),
      source,
      [toUnsupported(file, "markdown-parse-error", error)],
      true,
    );
  }
}

/**
 * Read a `.md` / `.mdx` file from disk (UTF-8) and parse it. Throws on
 * I/O errors and on unsupported extensions; never on document content
 * (see {@link parseDocument}).
 */
export async function parseDocumentFile(
  filePath: string,
): Promise<ParsedDocument> {
  const source = await readFile(filePath, "utf8");
  return parseDocument(source, filePath);
}

/* ------------------------------------------------------------------ */
/* Parsing internals                                                   */
/* ------------------------------------------------------------------ */

function parseWith(
  processor: Processor<MdastRoot, MdastRoot, MdastRoot>,
  source: string,
): MdastRoot {
  const root = processor.parse(source) as unknown as MdastRoot;
  stripEstree(root);
  return root;
}

function emptyRoot(): MdastRoot {
  return {
    type: "root",
    children: [],
    position: {
      start: { line: 1, column: 1, offset: 0 },
      end: { line: 1, column: 1, offset: 0 },
    },
  };
}

/**
 * remark-mdx attaches the acorn ESTree of every expression to
 * `node.data.estree`. It is a parse artefact: large, non-serializable in
 * spirit, and useless to later stages (which only need the expression
 * source text). Strip it so the returned tree stays small and stable.
 */
function stripEstree(node: MdastNode): void {
  if (node.data !== null && typeof node.data === "object") {
    const data = node.data as Record<string, unknown>;
    if ("estree" in data) {
      delete data.estree;
    }
  }
  for (const child of node.children ?? []) {
    stripEstree(child);
  }
}

function buildDocument(
  file: string,
  kind: DocumentKind,
  root: MdastRoot,
  source: string,
  unsupported: UnsupportedSyntax[],
  degraded: boolean,
): ParsedDocument {
  return {
    file,
    kind,
    root,
    nodes: flattenNodes(root, source),
    unsupported,
    degraded,
  };
}

/** Best-effort line/column extraction from a parser error. */
function errorPosition(error: unknown): { line: number; column: number } {
  const candidate = error as {
    place?: { line?: unknown; column?: unknown };
    line?: unknown;
    column?: unknown;
    message?: unknown;
  } | null;
  if (candidate !== null && typeof candidate === "object") {
    const place = candidate.place;
    if (
      place !== undefined &&
      typeof place.line === "number" &&
      Number.isInteger(place.line) &&
      place.line >= 1
    ) {
      const column =
        typeof place.column === "number" &&
        Number.isInteger(place.column) &&
        place.column >= 1
          ? place.column
          : 1;
      return { line: place.line, column };
    }
    if (
      typeof candidate.line === "number" &&
      Number.isInteger(candidate.line) &&
      candidate.line >= 1
    ) {
      const column =
        typeof candidate.column === "number" &&
        Number.isInteger(candidate.column) &&
        candidate.column >= 1
          ? candidate.column
          : 1;
      return { line: candidate.line, column };
    }
    if (typeof candidate.message === "string") {
      // VFileMessage stringifies as "line:column: reason".
      const match = /^(\d+):(\d+):/.exec(candidate.message);
      if (match !== null) {
        return { line: Number(match[1]), column: Number(match[2]) };
      }
    }
  }
  return { line: 1, column: 1 };
}

function toUnsupported(
  file: string,
  reason: UnsupportedSyntax["reason"],
  error: unknown,
): UnsupportedSyntax {
  const { line, column } = errorPosition(error);
  const rawMessage =
    error instanceof Error ? error.message : String(error ?? "parse error");
  // VFileMessage messages carry a "line:column:" prefix; keep the reason.
  const message = rawMessage.split("\n")[0] ?? rawMessage;
  return { file, line, column, reason, message };
}

/* ------------------------------------------------------------------ */
/* Flattening                                                          */
/* ------------------------------------------------------------------ */

/** Walk the tree depth-first, in document order, collecting known nodes. */
function flattenNodes(root: MdastRoot, source: string): DocNode[] {
  const nodes: DocNode[] = [];
  visit(root, source, nodes);
  return nodes;
}

function visit(node: MdastNode, source: string, out: DocNode[]): void {
  const flattened = toDocNode(node, source);
  if (flattened !== null) {
    out.push(flattened);
  }
  for (const child of node.children ?? []) {
    visit(child, source, out);
  }
}

function toDocNode(node: MdastNode, source: string): DocNode | null {
  const range = toRange(node, source);
  if (range === null) {
    return null;
  }
  switch (node.type) {
    case "heading": {
      const depth =
        typeof node.depth === "number" ? node.depth : 1;
      return {
        kind: "heading",
        ...range,
        depth,
        text: plainText(node),
      };
    }
    case "link": {
      return {
        kind: "link",
        ...range,
        url: typeof node.url === "string" ? node.url : "",
        title:
          typeof node.title === "string" && node.title !== ""
            ? node.title
            : null,
        text: plainText(node),
      };
    }
    case "inlineCode": {
      return {
        kind: "inlineCode",
        ...range,
        value: typeof node.value === "string" ? node.value : "",
      };
    }
    case "code": {
      return {
        kind: "code",
        ...range,
        lang:
          typeof node.lang === "string" && node.lang !== ""
            ? node.lang
            : null,
        meta:
          typeof node.meta === "string" && node.meta !== ""
            ? node.meta
            : null,
        value: typeof node.value === "string" ? node.value : "",
      };
    }
    case "mdxJsxFlowElement": {
      return {
        kind: "mdxJsxFlowElement",
        ...range,
        name: jsxName(node),
        attributes: jsxAttributes(node),
      };
    }
    case "mdxJsxTextElement": {
      return {
        kind: "mdxJsxTextElement",
        ...range,
        name: jsxName(node),
        attributes: jsxAttributes(node),
      };
    }
    case "mdxFlowExpression": {
      return {
        kind: "mdxFlowExpression",
        ...range,
        value: typeof node.value === "string" ? node.value : "",
      };
    }
    case "mdxTextExpression": {
      return {
        kind: "mdxTextExpression",
        ...range,
        value: typeof node.value === "string" ? node.value : "",
      };
    }
    case "mdxjsEsm": {
      return {
        kind: "mdxjsEsm",
        ...range,
        value: typeof node.value === "string" ? node.value : "",
      };
    }
    default:
      return null;
  }
}

/** Position range + exact source slice for a node; null when unpositioned. */
function toRange(
  node: MdastNode,
  source: string,
): { start: SourcePosition; end: SourcePosition; raw: string | null } | null {
  const position = node.position;
  if (position === undefined) {
    return null;
  }
  const startOffset =
    typeof position.start.offset === "number" ? position.start.offset : 0;
  const endOffset =
    typeof position.end.offset === "number"
      ? position.end.offset
      : startOffset;
  return {
    start: {
      line: position.start.line,
      column: position.start.column,
      offset: startOffset,
    },
    end: {
      line: position.end.line,
      column: position.end.column,
      offset: endOffset,
    },
    raw: source.slice(startOffset, endOffset),
  };
}

/**
 * Plain text of a node: concatenated `text` and `inlineCode` values of
 * all descendants (used for heading text and link labels).
 */
function plainText(node: MdastNode): string {
  let text = "";
  const collect = (current: MdastNode): void => {
    if (
      (current.type === "text" || current.type === "inlineCode") &&
      typeof current.value === "string"
    ) {
      text += current.value;
    }
    for (const child of current.children ?? []) {
      collect(child);
    }
  };
  collect(node);
  return text;
}

function jsxName(node: MdastNode): string | null {
  return typeof node.name === "string" && node.name !== ""
    ? node.name
    : null;
}

/**
 * JSX attributes as written. Expression values are kept as source text
 * (`value` on `mdxJsxExpressionAttribute`); nothing is evaluated.
 */
function jsxAttributes(node: MdastNode): JsxAttribute[] {
  const attributes: JsxAttribute[] = [];
  if (!Array.isArray(node.attributes)) {
    return attributes;
  }
  for (const attribute of node.attributes as MdastNode[]) {
    if (attribute.type === "mdxJsxExpressionAttribute") {
      attributes.push({
        name: null,
        value:
          typeof attribute.value === "string" ? attribute.value : null,
      });
      continue;
    }
    const value = attribute.value;
    attributes.push({
      name:
        typeof attribute.name === "string" && attribute.name !== ""
          ? attribute.name
          : null,
      value:
        value === null
          ? null
          : typeof value === "string"
            ? value
            : typeof value === "object" &&
                value !== null &&
                typeof (value as { value?: unknown }).value === "string"
              ? ((value as { value: string }).value as string)
              : null,
    });
  }
  return attributes;
}
