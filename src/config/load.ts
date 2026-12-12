/**
 * P043 DocCommandLint — config / registry / report loading (T002).
 *
 * Pure validation and file loading for the three frozen contracts. No
 * scanning, no process spawning, no network access — loading a config or a
 * manifest must never execute anything.
 *
 * `computeConfigHash` canonicalises the config (object keys sorted
 * recursively) before hashing, so the same logical config always yields
 * the same hash regardless of key order or formatting in the file.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type {
  CommandRegistry,
  DocCommandLintConfig,
  ScanReport,
} from "../core/types.js";
import {
  commandRegistrySchema,
  docCommandLintConfigSchema,
  scanReportSchema,
} from "./schemas.js";

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

/** Flatten a zod error into human-readable `path: message` lines. */
function zodErrors(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

function parseWith<T>(
  schema: z.ZodType<T>,
  input: unknown,
): ParseResult<T> {
  const result = schema.safeParse(input);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return { ok: false, errors: zodErrors(result.error) };
}

/** Validate an unknown value as a `doccommandlint.config/v1` config. */
export function parseConfig(input: unknown): ParseResult<DocCommandLintConfig> {
  return parseWith(docCommandLintConfigSchema, input);
}

/** Validate an unknown value as a `doccommandlint.registry/v1` registry. */
export function parseRegistry(input: unknown): ParseResult<CommandRegistry> {
  return parseWith(commandRegistrySchema, input);
}

/** Validate an unknown value as a `doccommandlint.report/v1` report. */
export function parseReport(input: unknown): ParseResult<ScanReport> {
  return parseWith(scanReportSchema, input);
}

async function loadJsonFile(
  filePath: string,
): Promise<{ ok: true; value: unknown } | { ok: false; errors: string[] }> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, errors: [`cannot read ${filePath}: ${reason}`] };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, errors: [`invalid JSON in ${filePath}: ${reason}`] };
  }
}

/** Read and validate a config file from disk. */
export async function loadConfigFile(
  filePath: string,
): Promise<ParseResult<DocCommandLintConfig>> {
  const loaded = await loadJsonFile(filePath);
  if (!loaded.ok) {
    return loaded;
  }
  return parseConfig(loaded.value);
}

/** Read and validate a registry manifest file from disk. */
export async function loadRegistryFile(
  filePath: string,
): Promise<ParseResult<CommandRegistry>> {
  const loaded = await loadJsonFile(filePath);
  if (!loaded.ok) {
    return loaded;
  }
  return parseRegistry(loaded.value);
}

/** Read and validate a report file from disk. */
export async function loadReportFile(
  filePath: string,
): Promise<ParseResult<ScanReport>> {
  const loaded = await loadJsonFile(filePath);
  if (!loaded.ok) {
    return loaded;
  }
  return parseReport(loaded.value);
}

/**
 * Canonical JSON: object keys sorted recursively, no whitespace.
 * Arrays keep their order — reordering an array changes the hash, which is
 * intended (targets, documents and suppressions are ordered).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",");
  return `{${body}}`;
}

/** SHA-256 (lowercase hex) of the canonical config JSON. */
export function computeConfigHash(config: DocCommandLintConfig): string {
  return createHash("sha256").update(canonicalJson(config), "utf8").digest("hex");
}
