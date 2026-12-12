/**
 * P043 DocCommandLint — comparator module barrel (T008).
 *
 * Re-exports the command/option/slash comparator so callers import
 * from `src/compare/index.js`.
 */

export {
  applySuppressions,
  compareExtractionResult,
  compareReferences,
  matchesFilePattern,
  registrySourceLabel,
  suppressionMatches,
  unsupportedToDiagnostic,
  type CompareOptions,
} from "./commands.js";
