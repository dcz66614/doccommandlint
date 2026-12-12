/**
 * P043 DocCommandLint — frozen zod schemas (T002).
 *
 * These are the runtime counterparts of `src/core/types.ts`. Each schema is
 * annotated `z.ZodType<T>` against the matching frozen interface, so the
 * runtime validator and the TypeScript type cannot drift apart without a
 * type error.
 *
 * Strictness is deliberate: every object is strict (unknown fields are
 * rejected, not stripped), `reason` is mandatory on suppressions, and
 * `probeHelp` only accepts `false` or `{ enabled: true, ... }` with an
 * absolute executable path and exactly `["--help"]`.
 *
 * The three JSON Schema files under `schemas/` are derived from these
 * schemas (see `configJsonSchema` / `registryJsonSchema` /
 * `reportJsonSchema` below) and kept in sync by
 * `tests/config/schemas-sync.test.ts`.
 */

import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  CONFIG_CONTRACT_ID,
  REGISTRY_CONTRACT_ID,
  REPORT_CONTRACT_ID,
  type AdapterKind,
  type AnchorConfig,
  type CommandReference,
  type CommandReferenceKind,
  type CommandReferenceOption,
  type CommandRegistry,
  type Diagnostic,
  type DiagnosticConfidence,
  type DiagnosticRuleId,
  type DiagnosticSeverity,
  type DocCommandLintConfig,
  type HelpSnapshotRef,
  type ProbeHelp,
  type ProbeHelpConfig,
  type RegistryCompleteness,
  type RegistryEntry,
  type RegistryEntryKind,
  type RegistryOption,
  type RegistrySource,
  type RegistrySourceKind,
  type ReportMetrics,
  type ScanReport,
  type SlashCommandScope,
  type SlashScopeCoverage,
  type Suppression,
  type TargetConfig,
} from "../core/types.js";

/** Non-empty string (rejects "" and whitespace-only strings). */
const nonEmptyString = z
  .string()
  .min(1)
  .refine((s) => s.trim().length > 0, {
    message: "must not be empty or whitespace-only",
  });

/** One path segment (a command name, an option name, ...). */
const pathSegment = nonEmptyString;

/** 1-based line/column number. */
const oneBasedPosition = z.number().int().min(1);

/** Non-negative integer counter. */
const nonNegativeCount = z.number().int().min(0);

/* ------------------------------------------------------------------ */
/* Shared enums                                                        */
/* ------------------------------------------------------------------ */

export const registryCompletenessSchema: z.ZodType<RegistryCompleteness> =
  z.enum(["complete", "partial", "unknown"]);

export const registryEntryKindSchema: z.ZodType<RegistryEntryKind> = z.enum([
  "cli-command",
  "slash-command",
]);

export const registrySourceKindSchema: z.ZodType<RegistrySourceKind> = z.enum([
  "source-ast",
  "help-snapshot",
  "manifest",
  "opencode-config",
]);

export const adapterKindSchema: z.ZodType<AdapterKind> = z.enum([
  "gemini",
  "opencode",
  "generic",
]);

export const diagnosticRuleIdSchema: z.ZodType<DiagnosticRuleId> = z.enum([
  "DCL-CMD-UNKNOWN",
  "DCL-OPTION-UNKNOWN",
  "DCL-SLASH-UNKNOWN",
  "DCL-ANCHOR-MISSING",
  "DCL-REGISTRY-INCOMPLETE",
  "DCL-PARSE-UNSUPPORTED",
  "DCL-IGNORED",
]);

export const diagnosticSeveritySchema: z.ZodType<DiagnosticSeverity> = z.enum([
  "error",
  "warning",
  "info",
]);

export const diagnosticConfidenceSchema: z.ZodType<DiagnosticConfidence> =
  z.enum(["confirmed", "unverifiable"]);

export const commandReferenceKindSchema: z.ZodType<CommandReferenceKind> =
  z.enum(["cli", "slash"]);

/* ------------------------------------------------------------------ */
/* Registry contract — doccommandlint.registry/v1                      */
/* ------------------------------------------------------------------ */

export const registryOptionSchema: z.ZodType<RegistryOption> =
  z.strictObject({
    long: nonEmptyString.optional(),
    short: nonEmptyString.optional(),
    takesValue: z.boolean().optional(),
    scopePath: z.array(pathSegment),
  });

export const slashCommandScopeSchema: z.ZodType<SlashCommandScope> =
  z.enum(["custom", "builtin"]);

export const slashScopeCoverageSchema: z.ZodType<SlashScopeCoverage> =
  z.strictObject({
    custom: registryCompletenessSchema,
    builtin: registryCompletenessSchema,
    knownBuiltinNames: z.array(nonEmptyString).optional(),
    builtinCoverage: z
      .strictObject({
        pinnedVersion: nonEmptyString,
        source: nonEmptyString,
        retrieved: nonEmptyString,
        tagCommit: nonEmptyString,
        tarballSha256: nonEmptyString,
      })
      .optional(),
  });

export const registryEntrySchema: z.ZodType<RegistryEntry> = z.strictObject({
  targetId: nonEmptyString,
  version: nonEmptyString.optional(),
  kind: registryEntryKindSchema,
  path: z.array(pathSegment),
  aliases: z.array(nonEmptyString),
  options: z.array(registryOptionSchema),
  sourceKind: registrySourceKindSchema,
  completeness: registryCompletenessSchema,
  sourcePath: nonEmptyString.optional(),
  scope: slashCommandScopeSchema.optional(),
});

export const registrySourceSchema: z.ZodType<RegistrySource> = z.strictObject({
  kind: registrySourceKindSchema,
  path: nonEmptyString.optional(),
  detail: nonEmptyString.optional(),
});

export const commandRegistrySchema: z.ZodType<CommandRegistry> = z
  .strictObject({
    schemaVersion: z.literal(1),
    targetId: nonEmptyString,
    version: nonEmptyString.optional(),
    completeness: registryCompletenessSchema,
    commands: z.array(registryEntrySchema),
    sources: z.array(registrySourceSchema),
    slashScopeCoverage: slashScopeCoverageSchema.optional(),
  })
  .refine(
    (r) => r.completeness !== "complete" || r.sources.length >= 1,
    {
      message:
        "a registry that claims completeness 'complete' must record at least one source",
    },
  )
  .refine(
    (r) => r.completeness !== "complete" || r.commands.length >= 1,
    {
      message:
        "a registry that claims completeness 'complete' must list at least one command",
    },
  );

/* ------------------------------------------------------------------ */
/* Config contract — doccommandlint.config/v1                          */
/* ------------------------------------------------------------------ */

export const probeHelpConfigSchema: z.ZodType<ProbeHelpConfig> =
  z.strictObject({
    enabled: z.literal(true),
    executablePath: nonEmptyString.refine((p) => isAbsolute(p), {
      message: "probeHelp.executablePath must be an absolute path",
    }),
    fixedArgs: z.tuple([z.literal("--help")]),
  });

export const probeHelpSchema: z.ZodType<ProbeHelp> = z.union([
  z.literal(false),
  probeHelpConfigSchema,
]);

export const helpSnapshotRefSchema: z.ZodType<HelpSnapshotRef> =
  z.strictObject({
    commandPath: z.array(pathSegment).min(1),
    path: nonEmptyString,
  });

export const targetConfigSchema: z.ZodType<TargetConfig> = z.strictObject({
  id: nonEmptyString,
  executable: nonEmptyString,
  aliases: z.array(nonEmptyString).min(1).optional(),
  adapter: adapterKindSchema,
  sourceRoot: nonEmptyString.optional(),
  version: nonEmptyString.optional(),
  helpSnapshot: nonEmptyString.optional(),
  helpSnapshots: z.array(helpSnapshotRefSchema).min(1).optional(),
  registryManifest: nonEmptyString.optional(),
  probeHelp: probeHelpSchema.optional(),
});

export const anchorConfigSchema: z.ZodType<AnchorConfig> = z.strictObject({
  enabled: z.boolean(),
  scope: z.enum(["repository", "file"]).optional(),
});

export const suppressionSchema: z.ZodType<Suppression> = z
  .strictObject({
    ruleId: diagnosticRuleIdSchema.optional(),
    file: nonEmptyString.optional(),
    reference: nonEmptyString.optional(),
    targetId: nonEmptyString.optional(),
    reason: nonEmptyString,
  })
  .refine(
    (s) =>
      s.ruleId !== undefined ||
      s.file !== undefined ||
      s.reference !== undefined ||
      s.targetId !== undefined,
    {
      message:
        "a suppression must select at least one of ruleId, file, reference, targetId",
    },
  );

export const docCommandLintConfigSchema: z.ZodType<DocCommandLintConfig> =
  z.strictObject({
    schemaVersion: z.literal(1),
    documents: z.array(nonEmptyString).min(1),
    targets: z.array(targetConfigSchema).min(1),
    anchors: anchorConfigSchema,
    suppressions: z.array(suppressionSchema),
  });

/* ------------------------------------------------------------------ */
/* Command references (produced by T004, consumed by T008)            */
/* ------------------------------------------------------------------ */

export const commandReferenceOptionSchema: z.ZodType<CommandReferenceOption> =
  z.strictObject({
    name: nonEmptyString,
    value: z.string().optional(),
  });

export const commandReferenceSchema: z.ZodType<CommandReference> =
  z.strictObject({
    file: nonEmptyString,
    line: oneBasedPosition,
    column: oneBasedPosition,
    endLine: oneBasedPosition.optional(),
    endColumn: oneBasedPosition.optional(),
    raw: nonEmptyString,
    kind: commandReferenceKindSchema,
    executable: nonEmptyString.optional(),
    commandPath: z.array(pathSegment),
    options: z.array(commandReferenceOptionSchema),
    targetId: nonEmptyString.optional(),
  });

/* ------------------------------------------------------------------ */
/* Report contract — doccommandlint.report/v1                          */
/* ------------------------------------------------------------------ */

export const diagnosticSchema: z.ZodType<Diagnostic> = z.strictObject({
  ruleId: diagnosticRuleIdSchema,
  severity: diagnosticSeveritySchema,
  file: nonEmptyString,
  line: oneBasedPosition,
  column: oneBasedPosition,
  endLine: oneBasedPosition.optional(),
  endColumn: oneBasedPosition.optional(),
  reference: nonEmptyString,
  targetId: nonEmptyString.optional(),
  registryVersion: nonEmptyString.optional(),
  registryCompleteness: registryCompletenessSchema,
  registrySource: nonEmptyString.optional(),
  confidence: diagnosticConfidenceSchema,
  message: nonEmptyString,
});

export const reportMetricsSchema: z.ZodType<ReportMetrics> = z.strictObject({
  errorCount: nonNegativeCount,
  warningCount: nonNegativeCount,
  infoCount: nonNegativeCount,
  unverifiableCount: nonNegativeCount,
  precision: z.number().min(0).max(1).optional(),
  recall: z.number().min(0).max(1).optional(),
});

export const scanReportSchema: z.ZodType<ScanReport> = z.strictObject({
  schemaVersion: z.literal(REPORT_CONTRACT_ID),
  toolVersion: nonEmptyString,
  scanTimestamp: z.iso.datetime({ offset: true }),
  configHash: z.string().regex(/^[0-9a-f]{64}$/, {
    message: "configHash must be a lowercase hex SHA-256 digest",
  }),
  targets: z.array(nonEmptyString).min(1),
  registrySources: z.array(registrySourceSchema),
  filesScanned: nonNegativeCount,
  referencesExtracted: nonNegativeCount,
  diagnostics: z.array(diagnosticSchema),
  metrics: reportMetricsSchema,
});

/* ------------------------------------------------------------------ */
/* JSON Schema derivations (committed under schemas/)                  */
/* ------------------------------------------------------------------ */

function buildJsonSchema(
  id: string,
  title: string,
  description: string,
  schema: z.ZodType,
): Record<string, unknown> {
  const generated = z.toJSONSchema(schema, {
    target: "draft-7",
  }) as Record<string, unknown> & { $schema?: string };
  const { $schema, ...rest } = generated;
  return { $schema, $id: id, title, description, ...rest };
}

/** JSON Schema for `doccommandlint.config/v1` (schemas/config.schema.json). */
export const configJsonSchema: Record<string, unknown> = buildJsonSchema(
  CONFIG_CONTRACT_ID,
  "DocCommandLint configuration",
  "Configuration file for doccommandlint (doccommandlint.config/v1). See PROJECT_BOOK.md §6.1.",
  docCommandLintConfigSchema,
);

/** JSON Schema for `doccommandlint.registry/v1` (schemas/registry.schema.json). */
export const registryJsonSchema: Record<string, unknown> = buildJsonSchema(
  REGISTRY_CONTRACT_ID,
  "DocCommandLint registry",
  "Explicit CLI registry manifest for doccommandlint (doccommandlint.registry/v1). See PROJECT_BOOK.md §5.3.",
  commandRegistrySchema,
);

/** JSON Schema for `doccommandlint.report/v1` (schemas/report.schema.json). */
export const reportJsonSchema: Record<string, unknown> = buildJsonSchema(
  REPORT_CONTRACT_ID,
  "DocCommandLint scan report",
  "Machine-readable scan report for doccommandlint (doccommandlint.report/v1). See PROJECT_BOOK.md §6.3.",
  scanReportSchema,
);
