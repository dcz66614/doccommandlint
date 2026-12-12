#!/usr/bin/env node
/**
 * P043 DocCommandLint — CLI entry point (T009).
 *
 * Commands (PROJECT_BOOK.md §4.2):
 *
 * - `doccommandlint scan [--config .doccommandlint.json] [paths...]`
 * - `doccommandlint scan --format json --out <path>`
 * - `doccommandlint scan --format table,json,html --out <dir>`
 * - `doccommandlint registry validate ./doccommandlint.registry.json`
 *
 * Exit codes (PROJECT_BOOK.md §4.2): 0 scan ok, no deterministic
 * errors; 1 deterministic document command errors; 2 config/input/
 * schema invalid; 3 registry read failure or required target
 * information unavailable. `UNVERIFIABLE` never causes exit 1.
 *
 * The entry point only wires commander to the scan pipeline
 * (`src/cli/scan.ts`); all scanning, reporting and exit-code logic
 * lives there and in `src/report/`, so it is unit-testable without
 * spawning a process. `main()` returns the exit code instead of
 * calling `process.exit`, for the same reason.
 */

import { Command, CommanderError } from "commander";
import {
  parseFormats,
  runScan,
  ScanFailure,
  writeScanOutputs,
  type ScanRequest,
} from "./scan.js";
import { loadManifestFile } from "../registry/manifest.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_OK,
  EXIT_REGISTRY_UNAVAILABLE,
  TOOL_VERSION,
  type ExitCode,
} from "../report/types.js";

export const VERSION = TOOL_VERSION;

/** Output sinks (stdout/stderr by default; injectable in tests). */
export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (text: string) => process.stdout.write(text),
  stderr: (text: string) => process.stderr.write(text),
};

interface ScanOptions {
  config?: string;
  format?: string;
  out?: string;
}

/** Build the commander program (no parsing, no process exit). */
export function createProgram(io: CliIo): {
  program: Command;
  getExitCode: () => ExitCode;
} {
  let exitCode: ExitCode = EXIT_OK;
  const program = new Command();
  program
    .name("doccommandlint")
    .description(
      "Check Markdown/MDX command references against a CLI registry — without executing the documented commands.",
    )
    .version(VERSION)
    .exitOverride();

  program
    .command("scan")
    .description("Scan documents and check command references against the registry")
    .argument("[paths...]", "documents or directories to scan (default: config documents globs)")
    .option("--config <path>", "config file (default: .doccommandlint.json)")
    .option("--format <formats>", "comma-separated report formats: table, json, html (default: table)")
    .option("--out <path>", "output file (json only) or directory (json/html or multiple formats)")
    .action(async (paths: string[], options: ScanOptions) => {
      try {
        const formats = parseFormats(options.format ?? "table");
        const request: ScanRequest = {
          cwd: process.cwd(),
          paths,
          formats,
        };
        if (options.config !== undefined) request.configPath = options.config;
        if (options.out !== undefined) request.out = options.out;
        const outcome = await runScan(request);
        for (const warning of outcome.warnings) {
          io.stderr(`doccommandlint: warning: ${warning}\n`);
        }
        await writeScanOutputs(
          outcome.report,
          formats,
          request.out,
          request.cwd,
          io.stdout,
          outcome.htmlOptions,
          outcome.warnings,
        );
        exitCode = outcome.exitCode;
      } catch (error) {
        if (error instanceof ScanFailure) {
          io.stderr(`doccommandlint: ${error.message}\n`);
          exitCode = error.exitCode;
        } else {
          const reason =
            error instanceof Error ? error.message : String(error);
          io.stderr(`doccommandlint: unexpected error: ${reason}\n`);
          exitCode = EXIT_INVALID_INPUT;
        }
      }
    });

  const registry = program
    .command("registry")
    .description("Registry commands");
  registry
    .command("validate")
    .description("Validate a doccommandlint.registry/v1 manifest file")
    .argument("<path>", "registry manifest file to validate")
    .action(async (manifestPath: string) => {
      const result = await loadManifestFile(manifestPath);
      if (!result.ok) {
        const unreadable = result.errors.some((e) =>
          e.startsWith("cannot read"),
        );
        io.stderr(
          `doccommandlint: invalid registry ${manifestPath}: ${result.errors.join("; ")}\n`,
        );
        exitCode = unreadable
          ? EXIT_REGISTRY_UNAVAILABLE
          : EXIT_INVALID_INPUT;
        return;
      }
      const registryValue = result.value;
      io.stdout(
        `valid registry: target ${JSON.stringify(registryValue.targetId)}, ` +
          `${registryValue.commands.length} command(s), ` +
          `completeness ${registryValue.completeness}\n`,
      );
      exitCode = EXIT_OK;
    });

  return { program, getExitCode: () => exitCode };
}

/**
 * Parse `argv` (without the node/script entries) and run the command.
 * Returns the process exit code. Commander parse errors (unknown
 * option, missing argument, …) are input errors → exit 2; `--help` /
 * `--version` → exit 0.
 */
export async function main(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
): Promise<ExitCode> {
  const { program, getExitCode } = createProgram(io);
  try {
    await program.parseAsync([...argv], { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) {
      if (
        error.code === "commander.helpDisplayed" ||
        error.code === "commander.version"
      ) {
        return EXIT_OK;
      }
      io.stderr(`doccommandlint: ${error.message}\n`);
      return EXIT_INVALID_INPUT;
    }
    const reason = error instanceof Error ? error.message : String(error);
    io.stderr(`doccommandlint: unexpected error: ${reason}\n`);
    return EXIT_INVALID_INPUT;
  }
  return getExitCode();
}

if (import.meta.url === `file://${process.argv[1] as string}`) {
  process.exitCode = await main(process.argv.slice(2));
}
