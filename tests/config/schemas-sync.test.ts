/**
 * P043 T002 — JSON Schema sync tests.
 *
 * The committed `schemas/*.schema.json` files are derived from the zod
 * schemas in `src/config/schemas.ts`. These tests fail if anyone edits a
 * committed schema file by hand without updating the zod source (or vice
 * versa), so the two can never drift apart silently.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  configJsonSchema,
  registryJsonSchema,
  reportJsonSchema,
} from "../../src/config/index.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const cases = [
  ["schemas/config.schema.json", configJsonSchema, "doccommandlint.config/v1"],
  [
    "schemas/registry.schema.json",
    registryJsonSchema,
    "doccommandlint.registry/v1",
  ],
  ["schemas/report.schema.json", reportJsonSchema, "doccommandlint.report/v1"],
] as const;

describe("schemas/*.schema.json stay in sync with the zod schemas", () => {
  for (const [relative, derived, id] of cases) {
    it(`${relative} matches the zod-derived JSON Schema`, async () => {
      const text = await readFile(path.join(repoRoot, relative), "utf8");
      const onDisk = JSON.parse(text) as unknown;
      expect(onDisk).toEqual(derived);
    });

    it(`${relative} carries $id ${id} and draft-07`, async () => {
      const text = await readFile(path.join(repoRoot, relative), "utf8");
      const onDisk = JSON.parse(text) as Record<string, unknown>;
      expect(onDisk.$id).toBe(id);
      expect(onDisk.$schema).toBe("http://json-schema.org/draft-07/schema#");
      expect(onDisk.type).toBe("object");
      expect(onDisk.additionalProperties).toBe(false);
    });
  }
});
