/**
 * P043 DocCommandLint — shell module barrel (T004).
 *
 * Re-exports the pure lexical tokenizer so the extractor (T004) and
 * later tasks import from `src/shell/index.js`.
 */

export {
  COMPOUND_COMMAND_KEYWORDS,
  splitSegments,
  stripLeadingAssignments,
  tokenizeShellLine,
  type ShellToken,
  type TokenizeOutcome,
  type UnverifiableReason,
} from "./tokenize.js";
