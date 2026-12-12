/**
 * P043 DocCommandLint — registry module barrel (T005).
 *
 * Re-exports the help snapshot parser, the explicit manifest loader,
 * the registry normalizer and the two built-in adapters (Gemini CLI,
 * OpenCode) so the comparator (T008) and the scan pipeline (T009)
 * import from `src/registry/index.js`. Adapters were wired in by T012
 * integration; T006/T007 deliberately left the barrel untouched.
 */

export {
  parseHelpSnapshot,
  parsedHelpToRegistry,
  type ParseHelpOptions,
  type ParsedHelp,
  type ParsedHelpCommand,
  type ParsedHelpOption,
} from "./help-parser.js";
export {
  loadManifestFile,
  parseManifest,
} from "./manifest.js";
export {
  checkEntryInvariants,
  emptyRegistry,
  normalizeRegistry,
  type NormalizeOptions,
  type NormalizeResult,
} from "./normalize.js";
export {
  GEMINI_COMMANDS_DIR,
  loadGeminiRegistry,
  parseGeminiSourceFile,
  type LoadGeminiOptions,
  type ParsedGeminiFile,
} from "./adapters/gemini.js";
export {
  OPENCODE_COMMAND_DIRS,
  OPENCODE_CONFIG_FILES,
  OPENCODE_DEFAULT_TARGET_ID,
  commandPathFromCommandFile,
  loadOpenCodeRegistry,
  parseOpenCodeCommandsConfig,
  scanOpenCodeRegistry,
  type OpenCodeAdapterOptions,
  type OpenCodeScanResult,
} from "./adapters/opencode.js";
