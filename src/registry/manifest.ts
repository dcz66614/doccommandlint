/**
 * P043 DocCommandLint — explicit registry manifest (T005).
 *
 * Reads a `doccommandlint.registry/v1` JSON manifest (PROJECT_BOOK.md
 * §3.2 source #3, §5.3; IMPLEMENTATION_PLAN.md §4.2) — the escape hatch
 * for CLIs whose registry cannot be read automatically.
 *
 * A manifest IS a `CommandRegistry`: it is first validated against the
 * frozen zod contract (`parseRegistry` from T002), then against the
 * semantic invariants the schema cannot express:
 *
 * - every entry belongs to the registry's own `targetId`;
 * - no duplicate (kind, path) entries — an explicit manifest must be
 *   unambiguous (merging duplicates is the normalizer's job, and only
 *   across different sources);
 * - every option's `scopePath` equals its entry's `path` (see
 *   `checkEntryInvariants` in `normalize.ts`): an option listed for one
 *   command must never be read as applying to another.
 *
 * A manifest that claims `complete` is taken at its word by this module
 * — the claim itself is the maintainer's assertion, and the frozen
 * contract already requires at least one source and one command for it.
 * Whether that claim survives merging with other (possibly incomplete)
 * sources is the normalizer's decision.
 *
 * This module only reads and validates; it never executes anything.
 */

import type { CommandRegistry } from "../core/types.js";
import { loadRegistryFile, parseRegistry, type ParseResult } from "../config/load.js";
import { checkEntryInvariants } from "./normalize.js";

/**
 * Validate an unknown value as a `doccommandlint.registry/v1` manifest.
 * Returns the frozen-contract errors first, then the semantic ones.
 */
export function parseManifest(input: unknown): ParseResult<CommandRegistry> {
  const parsed = parseRegistry(input);
  if (!parsed.ok) return parsed;
  const errors = checkEntryInvariants(
    parsed.value.targetId,
    parsed.value.commands,
  );
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return parsed;
}

/**
 * Read and validate a manifest file from disk. The returned registry is
 * used as-is (it already conforms to `doccommandlint.registry/v1`); the
 * normalizer merges it with other sources when needed.
 */
export async function loadManifestFile(
  filePath: string,
): Promise<ParseResult<CommandRegistry>> {
  const loaded = await loadRegistryFile(filePath);
  if (!loaded.ok) return loaded;
  const errors = checkEntryInvariants(
    loaded.value.targetId,
    loaded.value.commands,
  );
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return loaded;
}
