/**
 * P043 DocCommandLint — local anchor (fragment) checking (T008).
 *
 * Checks the fragments of local Markdown/MDX links against the headings
 * of the scanned documents (PROJECT_BOOK.md §3.1/§5.5,
 * IMPLEMENTATION_PLAN.md §5 T008).
 *
 * Scope of this module, deliberately narrow:
 *
 * - Only relative links inside scanned `.md` / `.mdx` files: `#frag`
 *   (same file) and `relative/path.md#frag` (another scanned file).
 *   External links (`https:`, `mailto:`, `//…`), links without a
 *   fragment, and bare `#` (top of page) are not checked — external
 *   link checking belongs to lychee, not to this tool.
 * - A missing fragment yields `DCL-ANCHOR-MISSING` (warning). The
 *   heading index is built from the fully parsed documents, so a miss
 *   against a scanned file is `confidence: "confirmed"`; the
 *   `registryCompleteness` field the frozen `Diagnostic` type requires
 *   is `"complete"` for the same reason (there is no registry involved
 *   here — the heading set is the complete evidence).
 * - A link whose target file was not scanned cannot be verified and is
 *   skipped silently (no diagnostic either way): the checker must not
 *   claim a heading is missing from a file it never read.
 * - `scope: "file"` checks only same-file fragments; `scope:
 *   "repository"` (default) also checks cross-file fragments against
 *   headings anywhere in the scanned set.
 * - Heading slugs follow the GitHub algorithm: lower-case, drop
 *   punctuation except `-`/`_`, spaces become `-`; repeated identical
 *   headings get `-1`, `-2`, … suffixes in document order.
 *
 * This module only reads parsed documents. It never fetches, executes,
 * or spawns anything.
 */

import { dirname, normalize, posix } from "node:path";
import type {
  Diagnostic,
  Suppression,
} from "../core/types.js";
import type { ParsedDocument } from "./markdown.js";
import { applySuppressions } from "../compare/commands.js";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

/** Options for the anchor checker. */
export interface AnchorCheckOptions {
  /**
   * `"repository"` (default) checks cross-file fragments against
   * headings anywhere in the scanned set; `"file"` only checks
   * fragments against headings in the same file.
   */
  scope?: "repository" | "file";
  /** Explicit suppressions; matched diagnostics become `DCL-IGNORED`. */
  suppressions?: Suppression[];
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * Check every local link fragment in `documents` against the headings
 * of the scanned set. Diagnostics come out in document order, then
 * link order within each document.
 */
export function checkAnchors(
  documents: readonly ParsedDocument[],
  options: AnchorCheckOptions = {},
): Diagnostic[] {
  const scope = options.scope ?? "repository";
  const byFile = new Map<string, ParsedDocument>();
  for (const doc of documents) {
    if (!byFile.has(normalize(doc.file))) byFile.set(normalize(doc.file), doc);
  }
  const slugsByFile = new Map<string, Set<string>>();
  for (const doc of documents) {
    slugsByFile.set(normalize(doc.file), headingSlugs(doc));
  }

  const diagnostics: Diagnostic[] = [];
  for (const doc of documents) {
    for (const node of doc.nodes) {
      if (node.kind !== "link") continue;
      const parsed = parseLocalFragmentLink(node.url);
      if (parsed === null) continue;
      const { pathPart, fragment } = parsed;

      const targetFile =
        pathPart === ""
          ? normalize(doc.file)
          : resolveRelativeLink(doc.file, pathPart);
      if (targetFile === null) continue;
      if (scope === "file" && targetFile !== normalize(doc.file)) continue;

      const targetSlugs = slugsByFile.get(targetFile);
      if (targetSlugs === undefined) continue; // Target not scanned.
      if (targetSlugs.has(fragment)) continue;

      diagnostics.push({
        ruleId: "DCL-ANCHOR-MISSING",
        severity: "warning",
        file: doc.file,
        line: node.start.line,
        column: node.start.column,
        endLine: node.end.line,
        endColumn: node.end.column,
        reference: node.url,
        registryCompleteness: "complete",
        confidence: "confirmed",
        message:
          `Fragment ${JSON.stringify(`#${fragment}`)} has no matching ` +
          `heading in ${targetFile === normalize(doc.file) ? "this file" : targetFile}.`,
      });
    }
  }
  return applySuppressions(diagnostics, options.suppressions ?? []);
}

/* ------------------------------------------------------------------ */
/* Heading slugs (GitHub algorithm)                                    */
/* ------------------------------------------------------------------ */

/**
 * Slugify one heading's text the way GitHub does: lower-case, remove
 * punctuation except `-` and `_`, spaces become `-`. Returns the base
 * slug without any duplicate `-N` suffix.
 */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
}

/**
 * All heading slugs of one document, with GitHub's duplicate suffixes:
 * the second identical heading gets `-1`, the third `-2`, and so on,
 * in document order.
 */
export function headingSlugs(doc: ParsedDocument): Set<string> {
  const slugs = new Set<string>();
  const seen = new Map<string, number>();
  for (const node of doc.nodes) {
    if (node.kind !== "heading") continue;
    const base = slugifyHeading(node.text);
    if (base === "") continue;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    slugs.add(count === 0 ? base : `${base}-${count}`);
  }
  return slugs;
}

/* ------------------------------------------------------------------ */
/* Link parsing                                                        */
/* ------------------------------------------------------------------ */

interface LocalFragmentLink {
  /** Relative path part before `#` (`""` = same file). */
  pathPart: string;
  /** Decoded fragment text (without `#`). */
  fragment: string;
}

/**
 * Parse a link URL into a local fragment link, or `null` when the link
 * is not a checkable local fragment link (external URL, no fragment,
 * empty fragment, non-Markdown target).
 *
 * Checked targets are `.md` / `.mdx` files only: a fragment on an
 * `.html` file or an image is outside this checker's heading index.
 */
export function parseLocalFragmentLink(
  url: string,
): LocalFragmentLink | null {
  if (url === "") return null;
  // External: any scheme (`https:`, `mailto:`, …) or protocol-relative.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(url)) return null;
  if (url.startsWith("//")) return null;
  const hash = url.indexOf("#");
  if (hash === -1) return null;
  const pathPart = url.slice(0, hash);
  const rawFragment = url.slice(hash + 1);
  if (rawFragment === "") return null; // Bare `#` = top of page.
  let fragment: string;
  try {
    fragment = decodeURIComponent(rawFragment);
  } catch {
    fragment = rawFragment;
  }
  if (fragment === "") return null;
  if (pathPart !== "") {
    const lower = pathPart.toLowerCase().split("?")[0] as string;
    if (!lower.endsWith(".md") && !lower.endsWith(".mdx")) return null;
  }
  return { pathPart, fragment };
}

/**
 * Resolve a relative link path against the linking file's directory.
 * A leading `/` is treated as repository-root relative (the scanned
 * `file` paths are root-relative). Returns the normalized root-relative
 * path, or `null` when the result escapes the repository root.
 */
export function resolveRelativeLink(
  fromFile: string,
  pathPart: string,
): string | null {
  const clean = pathPart.split("?")[0] as string;
  const joined =
    clean.startsWith("/") || clean.startsWith("\\")
      ? clean.replace(/^[/\\]+/, "")
      : posix.join(
          dirname(fromFile).split("\\").join("/"),
          clean,
        );
  const normalized = normalize(joined);
  if (
    normalized === ".." ||
    normalized.startsWith(`..${"/"}`) ||
    normalized.startsWith(`..\\`)
  ) {
    return null;
  }
  return normalized;
}
