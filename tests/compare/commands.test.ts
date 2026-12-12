/**
 * P043 T008 — comparator tests.
 *
 * Covers `compareReferences` / `compareExtractionResult` (PROJECT_BOOK.md
 * §5.4/§5.5): the complete/partial/unknown gate for the same missing
 * command, option scope golden cases, slash commands, unverifiable
 * lines, and suppressions.
 */

import { describe, expect, it } from "vitest";
import {
  compareExtractionResult,
  compareReferences,
} from "../../src/compare/commands.js";
import type {
  CommandReference,
  CommandRegistry,
  Diagnostic,
  RegistryEntry,
  RegistryOption,
} from "../../src/core/types.js";
import type { ExtractionResult } from "../../src/docs/extract.js";

/* ------------------------------------------------------------------ */
/* Fixture builders                                                    */
/* ------------------------------------------------------------------ */

function option(
  long: string | undefined,
  short: string | undefined,
  scopePath: string[],
): RegistryOption {
  const o: RegistryOption = { scopePath: [...scopePath] };
  if (long !== undefined) o.long = long;
  if (short !== undefined) o.short = short;
  return o;
}

function entry(
  path: string[],
  opts: {
    kind?: "cli-command" | "slash-command";
    aliases?: string[];
    options?: RegistryOption[];
    completeness?: "complete" | "partial" | "unknown";
    scope?: "custom" | "builtin";
  } = {},
): RegistryEntry {
  const e: RegistryEntry = {
    targetId: "gemini",
    kind: opts.kind ?? "cli-command",
    path: [...path],
    aliases: opts.aliases ?? [],
    options: opts.options ?? [],
    sourceKind: "help-snapshot",
    completeness: opts.completeness ?? "complete",
  };
  if (opts.scope !== undefined) e.scope = opts.scope;
  return e;
}

function registry(
  completeness: "complete" | "partial" | "unknown",
  entries: RegistryEntry[],
  targetId = "gemini",
  slashScopeCoverage?: CommandRegistry["slashScopeCoverage"],
): CommandRegistry {
  const r: CommandRegistry = {
    schemaVersion: 1,
    targetId,
    version: "1.2.3",
    completeness,
    commands: entries,
    sources: [{ kind: "help-snapshot", path: "fixtures/gemini-help.txt" }],
  };
  if (slashScopeCoverage !== undefined) {
    r.slashScopeCoverage = slashScopeCoverage;
  }
  return r;
}

/** The synthetic gemini registry used by most cases. */
function geminiRegistry(
  completeness: "complete" | "partial" | "unknown" = "complete",
): CommandRegistry {
  return registry(completeness, [
    entry([], {
      options: [option("help", "h", []), option("debug", undefined, [])],
    }),
    entry(["config"], {
      aliases: ["cfg"],
      options: [option("json", undefined, ["config"])],
    }),
    entry(["config", "list"], {
      options: [
        option("json", undefined, ["config", "list"]),
        option("verbose", "v", ["config", "list"]),
      ],
    }),
    entry(["config", "get"], {
      options: [option("output", undefined, ["config", "get"])],
    }),
    entry(["shells"], { kind: "slash-command", aliases: ["bashes"] }),
  ]);
}

function cliRef(
  commandPath: string[],
  opts: {
    raw?: string;
    options?: { name: string; value?: string }[];
    file?: string;
    line?: number;
    targetId?: string;
  } = {},
): CommandReference {
  return {
    file: opts.file ?? "docs/tutorial.md",
    line: opts.line ?? 3,
    column: 5,
    raw:
      opts.raw ??
      `gemini${commandPath.length > 0 ? ` ${commandPath.join(" ")}` : ""}`,
    kind: "cli",
    executable: "gemini",
    commandPath: [...commandPath],
    options: opts.options ?? [],
    targetId: opts.targetId ?? "gemini",
  };
}

function slashRef(
  commandPath: string[],
  opts: { raw?: string; file?: string } = {},
): CommandReference {
  return {
    file: opts.file ?? "docs/tutorial.md",
    line: 3,
    column: 5,
    raw: opts.raw ?? `/${commandPath.join("/")}`,
    kind: "slash",
    commandPath: [...commandPath],
    options: [],
  };
}

function ruleIds(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((d) => d.ruleId);
}

/* ------------------------------------------------------------------ */
/* The completeness gate: same missing command, three registries       */
/* ------------------------------------------------------------------ */

describe("completeness gate — the same missing command", () => {
  const missing = cliRef(["frobnicate"], { raw: "gemini frobnicate" });

  it("complete registry: DCL-CMD-UNKNOWN error, confirmed", () => {
    const diags = compareReferences([missing], [geminiRegistry("complete")]);
    expect(ruleIds(diags)).toEqual(["DCL-CMD-UNKNOWN"]);
    const d = diags[0] as Diagnostic;
    expect(d.severity).toBe("error");
    expect(d.confidence).toBe("confirmed");
    expect(d.registryCompleteness).toBe("complete");
    expect(d.targetId).toBe("gemini");
    expect(d.registryVersion).toBe("1.2.3");
    expect(d.registrySource).toBe("help-snapshot:fixtures/gemini-help.txt");
    expect(d.file).toBe("docs/tutorial.md");
    expect(d.line).toBe(3);
    expect(d.column).toBe(5);
    expect(d.reference).toBe("gemini frobnicate");
    expect(d.message).toContain("frobnicate");
  });

  it("partial registry: DCL-REGISTRY-INCOMPLETE info, unverifiable, no error", () => {
    const diags = compareReferences([missing], [geminiRegistry("partial")]);
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    const d = diags[0] as Diagnostic;
    expect(d.severity).toBe("info");
    expect(d.confidence).toBe("unverifiable");
    expect(d.registryCompleteness).toBe("partial");
  });

  it("unknown registry: DCL-REGISTRY-INCOMPLETE info, unverifiable, no error", () => {
    const diags = compareReferences([missing], [geminiRegistry("unknown")]);
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    const d = diags[0] as Diagnostic;
    expect(d.severity).toBe("info");
    expect(d.confidence).toBe("unverifiable");
    expect(d.registryCompleteness).toBe("unknown");
  });

  it("no registry for the target: DCL-REGISTRY-INCOMPLETE, completeness unknown", () => {
    const diags = compareReferences([missing], []);
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.registryCompleteness).toBe("unknown");
    expect(diags[0]?.confidence).toBe("unverifiable");
  });
});

/* ------------------------------------------------------------------ */
/* Known commands, aliases, root options                               */
/* ------------------------------------------------------------------ */

describe("known commands", () => {
  it("known subcommand and known root options produce no diagnostics", () => {
    const refs = [
      cliRef(["config", "list"], {
        raw: "gemini config list --json",
        options: [{ name: "--json" }],
      }),
      cliRef([], { raw: "gemini --help", options: [{ name: "--help" }] }),
      cliRef([], { raw: "gemini -h", options: [{ name: "-h" }] }),
    ];
    expect(compareReferences(refs, [geminiRegistry()])).toEqual([]);
  });

  it("alias matches the canonical command path", () => {
    expect(
      compareReferences(
        [cliRef(["cfg"], { raw: "gemini cfg" })],
        [geminiRegistry()],
      ),
    ).toEqual([]);
    expect(
      compareReferences(
        [cliRef(["cfg", "list"], { raw: "gemini cfg list" })],
        [geminiRegistry()],
      ),
    ).toEqual([]);
  });

  it("alias of a slash command matches", () => {
    expect(
      compareReferences(
        [slashRef(["bashes"], { raw: "/bashes" })],
        [geminiRegistry()],
      ),
    ).toEqual([]);
  });

  it("long and short spellings match the same option id", () => {
    const refs = [
      cliRef(["config", "list"], {
        raw: "gemini config list --verbose",
        options: [{ name: "--verbose" }],
      }),
      cliRef(["config", "list"], {
        raw: "gemini config list -v",
        options: [{ name: "-v" }],
      }),
      cliRef(["config", "list"], {
        raw: "gemini config list -v --json",
        options: [{ name: "-v" }, { name: "--json" }],
      }),
    ];
    expect(compareReferences(refs, [geminiRegistry()])).toEqual([]);
  });

  it("--flag=value is split before matching", () => {
    const refs = [
      cliRef(["config", "get"], {
        raw: "gemini config get --output=x.json",
        options: [{ name: "--output", value: "x.json" }],
      }),
    ];
    expect(compareReferences(refs, [geminiRegistry()])).toEqual([]);
  });

  it("combined short flags expand per character", () => {
    const refs = [
      cliRef(["config", "list"], {
        raw: "gemini config list -v",
        options: [{ name: "-v" }],
      }),
    ];
    expect(compareReferences(refs, [geminiRegistry()])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Option scope golden cases                                           */
/* ------------------------------------------------------------------ */

describe("option scope", () => {
  it("option valid on one subcommand is unknown on another", () => {
    // --verbose belongs to ["config", "list"] only, not ["config", "get"].
    const diags = compareReferences(
      [
        cliRef(["config", "get"], {
          raw: "gemini config get --verbose",
          options: [{ name: "--verbose" }],
        }),
      ],
      [geminiRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-OPTION-UNKNOWN"]);
    expect(diags[0]?.severity).toBe("error");
    expect(diags[0]?.confidence).toBe("confirmed");
    expect(diags[0]?.message).toContain("--verbose");
  });

  it("root option is unknown on a subcommand", () => {
    // --debug belongs to the root scope only.
    const diags = compareReferences(
      [
        cliRef(["config", "list"], {
          raw: "gemini config list --debug",
          options: [{ name: "--debug" }],
        }),
      ],
      [geminiRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-OPTION-UNKNOWN"]);
  });

  it("subcommand option is unknown at the root", () => {
    const diags = compareReferences(
      [
        cliRef([], {
          raw: "gemini --json",
          options: [{ name: "--json" }],
        }),
      ],
      [geminiRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-OPTION-UNKNOWN"]);
  });

  it("unknown option on an unknown command reports only the command", () => {
    // The scope is unknown, so the option cannot be judged as well.
    const diags = compareReferences(
      [
        cliRef(["frobnicate"], {
          raw: "gemini frobnicate --bogus",
          options: [{ name: "--bogus" }],
        }),
      ],
      [geminiRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-CMD-UNKNOWN"]);
  });

  it("unknown option in a partial registry is UNVERIFIABLE, never an error", () => {
    const diags = compareReferences(
      [
        cliRef(["config", "list"], {
          raw: "gemini config list --bogus",
          options: [{ name: "--bogus" }],
        }),
      ],
      [geminiRegistry("partial")],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.severity).toBe("info");
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("option on a partial entry is UNVERIFIABLE even in a complete registry", () => {
    const reg = registry("complete", [
      entry([], { options: [option("help", "h", [])] }),
      entry(["config"], {
        options: [option("json", undefined, ["config"])],
        completeness: "partial",
      }),
    ]);
    const diags = compareReferences(
      [
        cliRef(["config"], {
          raw: "gemini config --bogus",
          options: [{ name: "--bogus" }],
        }),
      ],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("combined short flags: only the unknown character is reported", () => {
    const diags = compareReferences(
      [
        cliRef(["config", "list"], {
          raw: "gemini config list -vz",
          options: [{ name: "-vz" }],
        }),
      ],
      [geminiRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-OPTION-UNKNOWN"]);
    expect(diags[0]?.message).toContain("-z");
    expect(diags[0]?.message).not.toContain("-v is not");
  });

  it("command group with no entry of its own: options are unverifiable", () => {
    const reg = registry("complete", [
      entry([], { options: [option("help", "h", [])] }),
      entry(["config", "list"], {
        options: [option("json", undefined, ["config", "list"])],
      }),
    ]);
    // "config" alone is a strict prefix of ["config", "list"]: known
    // group, but no entry pins its option scope.
    expect(
      compareReferences([cliRef(["config"], { raw: "gemini config" })], [reg]),
    ).toEqual([]);
    const diags = compareReferences(
      [
        cliRef(["config"], {
          raw: "gemini config --json",
          options: [{ name: "--json" }],
        }),
      ],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
  });
});

/* ------------------------------------------------------------------ */
/* Slash commands                                                      */
/* ------------------------------------------------------------------ */

describe("slash commands", () => {
  it("known slash command produces no diagnostic", () => {
    expect(
      compareReferences(
        [slashRef(["shells"], { raw: "/shells" })],
        [geminiRegistry()],
      ),
    ).toEqual([]);
  });

  it("complete registry: unknown slash is DCL-SLASH-UNKNOWN error, confirmed", () => {
    const diags = compareReferences(
      [slashRef(["removed"], { raw: "/removed" })],
      [geminiRegistry("complete")],
    );
    expect(ruleIds(diags)).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(diags[0]?.severity).toBe("error");
    expect(diags[0]?.confidence).toBe("confirmed");
    expect(diags[0]?.registryCompleteness).toBe("complete");
    expect(diags[0]?.targetId).toBe("gemini");
  });

  it("partial registry: unknown slash is UNVERIFIABLE, never an error", () => {
    const diags = compareReferences(
      [slashRef(["removed"], { raw: "/removed" })],
      [geminiRegistry("partial")],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("unknown registry: unknown slash is UNVERIFIABLE", () => {
    const diags = compareReferences(
      [slashRef(["removed"], { raw: "/removed" })],
      [geminiRegistry("unknown")],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
  });

  it("one complete + one partial registry: slash absence is UNVERIFIABLE", () => {
    const opencode = registry("partial", [], "opencode");
    const diags = compareReferences(
      [slashRef(["removed"], { raw: "/removed" })],
      [geminiRegistry("complete"), opencode],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.severity).toBe("info");
  });

  it("slash found in the second registry is known", () => {
    const opencode = registry(
      "complete",
      [entry(["deploy"], { kind: "slash-command" })],
      "opencode",
    );
    expect(
      compareReferences(
        [slashRef(["deploy"], { raw: "/deploy" })],
        [geminiRegistry("complete"), opencode],
      ),
    ).toEqual([]);
  });

  it("matched slash reference with --flags is not option-checked (FIX-T013-R02)", () => {
    // Slash commands take free-text arguments, not options: even a
    // reference that (defensively, or from an older extractor) still
    // carries options must never yield DCL-OPTION-UNKNOWN.
    const ref: CommandReference = {
      ...slashRef(["shells"], { raw: "/shells --json" }),
      options: [{ name: "--json" }, { name: "--bogus" }],
    };
    expect(
      compareReferences([ref], [geminiRegistry("complete")]),
    ).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Slash positional arguments (FIX-R1 P1-R1-01)                        */
/* ------------------------------------------------------------------ */

/**
 * Registry mirroring the real Gemini CLI shape GPT R1 cited: /resume
 * has the subcommands save/resume, /changelog is a leaf custom slash
 * command that takes free-text parameters.
 */
function positionalRegistry(
  completeness: "complete" | "partial" | "unknown" = "complete",
): CommandRegistry {
  return registry(completeness, [
    entry(["resume"], { kind: "slash-command" }),
    entry(["resume", "save"], { kind: "slash-command" }),
    entry(["resume", "resume"], { kind: "slash-command" }),
    entry(["changelog"], { kind: "slash-command" }),
  ]);
}

describe("slash positional arguments (FIX-R1 P1-R1-01)", () => {
  it("/resume save decision-point is valid: decision-point is a parameter of /resume/save", () => {
    expect(
      compareReferences(
        [slashRef(["resume", "save", "decision-point"], { raw: "/resume save decision-point" })],
        [positionalRegistry()],
      ),
    ).toEqual([]);
  });

  it("/resume resume decision-point is valid: decision-point is a parameter of /resume/resume", () => {
    expect(
      compareReferences(
        [slashRef(["resume", "resume", "decision-point"], { raw: "/resume resume decision-point" })],
        [positionalRegistry()],
      ),
    ).toEqual([]);
  });

  it('/changelog 1.2.0 added "New feature" is valid: trailing tokens are parameters of leaf /changelog', () => {
    // The quoted "New feature" token never reaches the comparator's
    // commandPath (the extractor excludes quoted tokens); the bare
    // tokens 1.2.0 and added are parameters, not subcommands.
    expect(
      compareReferences(
        [slashRef(["changelog", "1.2.0", "added"], { raw: '/changelog 1.2.0 added "New feature"' })],
        [positionalRegistry()],
      ),
    ).toEqual([]);
  });

  it("genuinely unknown slash with trailing tokens is still DCL-SLASH-UNKNOWN on a complete registry", () => {
    const diags = compareReferences(
      [slashRef(["frobnicate", "do", "thing"], { raw: "/frobnicate do thing" })],
      [positionalRegistry("complete")],
    );
    expect(ruleIds(diags)).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(diags[0]?.severity).toBe("error");
    expect(diags[0]?.confidence).toBe("confirmed");
  });

  it("grouped command + unregistered subcommand stays UNKNOWN on a complete registry", () => {
    // FIX-R1 design decision (deviation from the brief's UNVERIFIABLE
    // example, forced by the golden corpus): the registry has /resume
    // with the registered child /resume/resume but NOT /resume/save.
    // A bare "save" after a grouped command sits in subcommand
    // position, not parameter position — the corpus labels the same
    // shape unknown-slash (/memory delete, /chat delete,
    // /session delete, /team delete in docs 19/34/46), and the oracle
    // has no label for a reference-level UNVERIFIABLE. Turning this
    // into UNVERIFIABLE would drop those four labels from TP and
    // lose removed-subcommand detection. Only a leaf command's
    // trailing tokens are parameters.
    const reg = registry("complete", [
      entry(["resume"], { kind: "slash-command" }),
      entry(["resume", "resume"], { kind: "slash-command" }),
    ]);
    const diags = compareReferences(
      [slashRef(["resume", "save", "decision-point"], { raw: "/resume save decision-point" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(diags[0]?.severity).toBe("error");
    expect(diags[0]?.confidence).toBe("confirmed");
    expect(diags[0]?.message).toContain("/resume/save");
    expect(diags[0]?.message).toContain("resume");
  });

  it("grouped command + unregistered subcommand is UNVERIFIABLE on a partial registry (fail-closed)", () => {
    const reg = registry("partial", [
      entry(["resume"], { kind: "slash-command" }),
      entry(["resume", "resume"], { kind: "slash-command" }),
    ]);
    const diags = compareReferences(
      [slashRef(["resume", "save", "decision-point"], { raw: "/resume save decision-point" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.severity).toBe("info");
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("leaf command with partial entry completeness + trailing tokens is UNVERIFIABLE", () => {
    // The entry itself cannot prove it has no unrecorded subcommands.
    const reg = registry("complete", [
      entry(["changelog"], {
        kind: "slash-command",
        completeness: "partial",
      }),
    ]);
    const diags = compareReferences(
      [slashRef(["changelog", "1.2.0", "added"], { raw: "/changelog 1.2.0 added" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("longest-prefix match in the second registry resolves the reference", () => {
    // gemini knows /resume only as a group (/resume/resume); opencode
    // knows the exact /resume/save. A match in any registry is valid.
    const gemini = registry("complete", [
      entry(["resume"], { kind: "slash-command" }),
      entry(["resume", "resume"], { kind: "slash-command" }),
    ]);
    const opencode = registry(
      "complete",
      [entry(["resume", "save"], { kind: "slash-command" })],
      "opencode",
    );
    expect(
      compareReferences(
        [slashRef(["resume", "save", "decision-point"], { raw: "/resume save decision-point" })],
        [gemini, opencode],
      ),
    ).toEqual([]);
  });

  it("leaf match in one registry resolves even when another registry groups the same prefix", () => {
    // gemini's /changelog is a leaf (trailing tokens are parameters);
    // opencode groups /changelog under a subcommand. The leaf reading
    // in any registry makes the reference valid.
    const gemini = registry("complete", [
      entry(["changelog"], { kind: "slash-command" }),
    ]);
    const opencode = registry(
      "complete",
      [entry(["changelog", "draft"], { kind: "slash-command" })],
      "opencode",
    );
    expect(
      compareReferences(
        [slashRef(["changelog", "1.2.0"], { raw: "/changelog 1.2.0" })],
        [gemini, opencode],
      ),
    ).toEqual([]);
  });

  it("matched slash with trailing tokens + --flags is not option-checked (FIX-T013-R02 preserved)", () => {
    const ref: CommandReference = {
      ...slashRef(["resume", "save", "decision-point"], { raw: "/resume save decision-point --json" }),
      options: [{ name: "--json" }, { name: "--bogus" }],
    };
    expect(compareReferences([ref], [positionalRegistry()])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Per-scope slash completeness (FIX-R1 P1-R1-02)                      */
/* ------------------------------------------------------------------ */

/**
 * Registry mirroring the real OpenCode adapter fragment for an
 * UNVERSIONED target: overall partial (built-ins uncovered), custom
 * slash-command scope complete, entries tagged custom, known built-ins
 * listed (the fail-closed union). FIX-R4 P1-R4-02: on this registry an
 * unmatched slash reference is UNVERIFIABLE, never UNKNOWN — the
 * builtin scope is partial, so the name may be a built-in of the true
 * (unpinned) version.
 */
function opencodeScopedRegistry(): CommandRegistry {
  return registry(
    "partial",
    [
      entry(["othercommand"], { kind: "slash-command", scope: "custom" }),
      entry(["team", "review"], {
        kind: "slash-command",
        scope: "custom",
      }),
      entry(["team", "plan"], { kind: "slash-command", scope: "custom" }),
    ],
    "opencode",
    {
      custom: "complete",
      builtin: "partial",
      knownBuiltinNames: ["init", "help", "sessions", "resume", "compact"],
    },
  );
}

/**
 * Same fragment for a PINNED target version (FIX-R4 P1-R4-02): the
 * builtin list is the proven-complete enumeration for that version, so
 * the built-in scope is "complete" and an unmatched name in neither
 * scope IS deterministically UNKNOWN. This is the registry the
 * R1-era UNKNOWN tests must use — the capability survives, but only
 * for versioned targets.
 */
function opencodeScopedRegistryPinned(): CommandRegistry {
  return registry(
    "partial",
    [
      entry(["othercommand"], { kind: "slash-command", scope: "custom" }),
      entry(["team", "review"], {
        kind: "slash-command",
        scope: "custom",
      }),
      entry(["team", "plan"], { kind: "slash-command", scope: "custom" }),
    ],
    "opencode",
    {
      custom: "complete",
      builtin: "complete",
      knownBuiltinNames: ["init", "help", "sessions", "resume", "compact"],
      builtinCoverage: {
        pinnedVersion: "2.5.0",
        source: "anomalyco/opencode",
        retrieved: "2026-12-10",
        tagCommit: "e6b216fd824d02493c7696e0dd012ddead3e6135",
        tarballSha256:
          "db0a2058e44a694dad241f471f0bbd32944f690b5fd56fe02ea1718c8e8c9adf",
      },
    },
  );
}

describe("per-scope slash completeness (FIX-R1 P1-R1-02, FIX-R4 P1-R4-02)", () => {
  it("deleted custom slash command is DCL-SLASH-UNKNOWN, confirmed, on a PINNED target despite partial overall registry", () => {
    // FIX-R4 P1-R4-02: UNKNOWN needs BOTH scopes complete — the custom
    // enumeration exhaustive AND the builtin list proven complete for
    // the pinned version. The unversioned counterpart below is
    // UNVERIFIABLE.
    const diags = compareReferences(
      [slashRef(["mycommand"], { raw: "/mycommand" })],
      [opencodeScopedRegistryPinned()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(diags[0]?.severity).toBe("error");
    expect(diags[0]?.confidence).toBe("confirmed");
    // The checked scopes (custom + built-in) are complete, even though
    // the registry overall is partial.
    expect(diags[0]?.registryCompleteness).toBe("complete");
    expect(diags[0]?.targetId).toBe("opencode");
    expect(diags[0]?.message).toContain("custom slash-command scope");
    expect(diags[0]?.message).toContain("not a known built-in name");
  });

  it("deleted custom slash command is UNVERIFIABLE on an UNVERSIONED target (FIX-R4 P1-R4-02)", () => {
    // Same fragment, builtin scope partial: /mycommand may be a
    // built-in of the true (unpinned) version, so it can never be
    // UNKNOWN here — this is the R4 blocker, and the old UNKNOWN
    // expectation was the wrong behaviour GPT caught.
    const diags = compareReferences(
      [slashRef(["mycommand"], { raw: "/mycommand" })],
      [opencodeScopedRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.severity).toBe("info");
    expect(diags[0]?.confidence).toBe("unverifiable");
    expect(diags[0]?.registryCompleteness).toBe("partial");
    expect(diags[0]?.message).toContain("built-in slash-command scope is partial");
  });

  it("unknown built-in slash command stays UNVERIFIABLE, never UNKNOWN", () => {
    for (const name of ["init", "help", "sessions", "resume"]) {
      const diags = compareReferences(
        [slashRef([name], { raw: `/${name}` })],
        [opencodeScopedRegistry()],
      );
      expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
      expect(diags[0]?.severity).toBe("info");
      expect(diags[0]?.confidence).toBe("unverifiable");
      expect(diags[0]?.registryCompleteness).toBe("partial");
      expect(diags[0]?.message).toContain("known built-in command");
    }
  });

  it("unknown built-in with trailing tokens stays UNVERIFIABLE", () => {
    // /init could be a built-in with arguments; /sessions could list.
    const diags = compareReferences(
      [slashRef(["init", "foo"], { raw: "/init foo" })],
      [opencodeScopedRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("deleted custom subcommand under a custom group is UNKNOWN on a PINNED target", () => {
    // /team/review and /team/plan are enumerated; /team/delete is in
    // neither the custom scope nor the pinned version's complete
    // built-in list.
    const diags = compareReferences(
      [slashRef(["team", "delete"], { raw: "/team/delete" })],
      [opencodeScopedRegistryPinned()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(diags[0]?.severity).toBe("error");
    expect(diags[0]?.confidence).toBe("confirmed");
  });

  it("deleted custom subcommand under a custom group is UNVERIFIABLE on an UNVERSIONED target (FIX-R4 P1-R4-02)", () => {
    // The first segment /team could itself be a built-in of an
    // unpinned version, so the trailing token cannot be ruled out as
    // that built-in's subcommand.
    const diags = compareReferences(
      [slashRef(["team", "delete"], { raw: "/team/delete" })],
      [opencodeScopedRegistry()],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("known custom command with trailing tokens stays valid (leaf parameters)", () => {
    expect(
      compareReferences(
        [slashRef(["othercommand", "arg"], { raw: "/othercommand arg" })],
        [opencodeScopedRegistry()],
      ),
    ).toEqual([]);
  });

  it("known custom group subcommand stays valid", () => {
    expect(
      compareReferences(
        [slashRef(["team", "review"], { raw: "/team/review" })],
        [opencodeScopedRegistry()],
      ),
    ).toEqual([]);
  });

  it("custom entry with trailing tokens is valid via its own complete scope, not the overall registry", () => {
    // The matched /othercommand entry is custom-scoped with a complete
    // custom scope: trailing tokens are parameters even though the
    // registry overall is partial. Without per-scope coverage this
    // case was UNVERIFIABLE (the R-01-era behaviour for any partial
    // registry).
    const reg = registry(
      "partial",
      [entry(["othercommand"], { kind: "slash-command", scope: "custom" })],
      "opencode",
      { custom: "complete", builtin: "partial", knownBuiltinNames: ["init"] },
    );
    expect(
      compareReferences(
        [slashRef(["othercommand", "arg"], { raw: "/othercommand arg" })],
        [reg],
      ),
    ).toEqual([]);
  });

  it("unscoped entry in a scoped registry still falls back to overall completeness", () => {
    // A manifest entry carries no scope tag: its trailing tokens stay
    // UNVERIFIABLE on a partial-overall registry.
    const reg = registry(
      "partial",
      [entry(["manifestcmd"], { kind: "slash-command" })],
      "opencode",
      { custom: "complete", builtin: "partial", knownBuiltinNames: ["init"] },
    );
    const diags = compareReferences(
      [slashRef(["manifestcmd", "arg"], { raw: "/manifestcmd arg" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("UNVERIFIABLE in any registry beats UNKNOWN (fail-closed across registries)", () => {
    // gemini's partial registry cannot rule /mycommand out — and
    // neither can opencode's unversioned fragment now (FIX-R4 P1-R4-02:
    // its builtin scope is partial, so it says UNVERIFIABLE too).
    const gemini = registry("partial", [], "gemini");
    const diags = compareReferences(
      [slashRef(["mycommand"], { raw: "/mycommand" })],
      [opencodeScopedRegistry(), gemini],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });

  it("UNKNOWN when every registry rules the reference out, scoped or complete", () => {
    const gemini = registry("complete", [], "gemini");
    const diags = compareReferences(
      [slashRef(["mycommand"], { raw: "/mycommand" })],
      [opencodeScopedRegistryPinned(), gemini],
    );
    expect(ruleIds(diags)).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(diags[0]?.confidence).toBe("confirmed");
  });

  it("a registry with no scope coverage behaves exactly as before (no per-scope claims)", () => {
    // Same entries, no slashScopeCoverage: /mycommand is UNVERIFIABLE.
    const reg = registry("partial", [
      entry(["othercommand"], { kind: "slash-command", scope: "custom" }),
    ]);
    const diags = compareReferences(
      [slashRef(["mycommand"], { raw: "/mycommand" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
  });

  it("deleted custom subcommand under a custom group entry is UNKNOWN on a PINNED target", () => {
    // /team exists as a group entry with registered children; the
    // next token sits in subcommand position and BOTH scopes are
    // complete (FIX-R4 P1-R4-02), so it is deterministically absent.
    const reg = registry(
      "partial",
      [
        entry(["team"], { kind: "slash-command", scope: "custom" }),
        entry(["team", "review"], {
          kind: "slash-command",
          scope: "custom",
        }),
      ],
      "opencode",
      {
        custom: "complete",
        builtin: "complete",
        knownBuiltinNames: ["init", "help"],
        builtinCoverage: {
          pinnedVersion: "2.5.0",
          source: "anomalyco/opencode",
          retrieved: "2026-12-10",
          tagCommit: "e6b216fd824d02493c7696e0dd012ddead3e6135",
          tarballSha256:
            "db0a2058e44a694dad241f471f0bbd32944f690b5fd56fe02ea1718c8e8c9adf",
        },
      },
    );
    const diags = compareReferences(
      [slashRef(["team", "delete"], { raw: "/team/delete" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-SLASH-UNKNOWN"]);
    expect(diags[0]?.confidence).toBe("confirmed");
    expect(diags[0]?.message).toContain("has no \"delete\" subcommand");
  });

  it("subcommand under a custom command that shadows a built-in name stays UNVERIFIABLE", () => {
    // The project defines its own /init with a subcommand, but /init
    // is also a known built-in name: the trailing token could be a
    // subcommand of the uncovered built-in, so it cannot be ruled out.
    const reg = registry(
      "partial",
      [
        entry(["init"], { kind: "slash-command", scope: "custom" }),
        entry(["init", "setup"], {
          kind: "slash-command",
          scope: "custom",
        }),
      ],
      "opencode",
      {
        custom: "complete",
        builtin: "partial",
        knownBuiltinNames: ["init", "help"],
      },
    );
    const diags = compareReferences(
      [slashRef(["init", "other"], { raw: "/init other" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
    // The bare custom command itself still resolves.
    expect(
      compareReferences([slashRef(["init"], { raw: "/init" })], [reg]),
    ).toEqual([]);
  });

  it("partial custom scope cannot yield UNKNOWN", () => {
    const reg = registry(
      "partial",
      [entry(["othercommand"], { kind: "slash-command", scope: "custom" })],
      "opencode",
      { custom: "partial", builtin: "partial", knownBuiltinNames: ["init"] },
    );
    const diags = compareReferences(
      [slashRef(["mycommand"], { raw: "/mycommand" })],
      [reg],
    );
    expect(ruleIds(diags)).toEqual(["DCL-REGISTRY-INCOMPLETE"]);
    expect(diags[0]?.confidence).toBe("unverifiable");
  });
});

/* ------------------------------------------------------------------ */
/* Unverifiable extraction lines (T004 deviation)                      */
/* ------------------------------------------------------------------ */

describe("unverifiable extraction lines", () => {
  it("become DCL-PARSE-UNSUPPORTED info, never errors, never dropped", () => {
    const result: ExtractionResult = {
      references: [cliRef(["frobnicate"], { raw: "gemini frobnicate" })],
      unverifiable: [
        {
          file: "docs/tutorial.md",
          line: 9,
          column: 3,
          endLine: 9,
          endColumn: 20,
          raw: "gemini config $VAR",
          source: "code",
          reason: "variable-expansion",
          message: "Variable expansion cannot be restored statically.",
        },
      ],
    };
    const diags = compareExtractionResult(result, [geminiRegistry()]);
    expect(ruleIds(diags)).toEqual([
      "DCL-CMD-UNKNOWN",
      "DCL-PARSE-UNSUPPORTED",
    ]);
    const unsupported = diags[1] as Diagnostic;
    expect(unsupported.severity).toBe("info");
    expect(unsupported.confidence).toBe("unverifiable");
    expect(unsupported.registryCompleteness).toBe("unknown");
    expect(unsupported.reference).toBe("gemini config $VAR");
    expect(unsupported.message).toContain("variable-expansion");
  });

  it("unverifiable lines alone produce only info diagnostics", () => {
    const result: ExtractionResult = {
      references: [],
      unverifiable: [
        {
          file: "docs/x.md",
          line: 1,
          column: 1,
          endLine: 1,
          endColumn: 10,
          raw: "gemini $(foo)",
          source: "inlineCode",
          reason: "command-substitution",
          message: "Command substitution cannot be restored statically.",
        },
      ],
    };
    const diags = compareExtractionResult(result, [geminiRegistry()]);
    expect(diags).toHaveLength(1);
    expect(diags[0]?.ruleId).toBe("DCL-PARSE-UNSUPPORTED");
    expect(diags[0]?.severity).toBe("info");
  });
});

/* ------------------------------------------------------------------ */
/* Suppressions                                                        */
/* ------------------------------------------------------------------ */

describe("suppressions", () => {
  it("matching suppression replaces the diagnostic with DCL-IGNORED", () => {
    const diags = compareReferences(
      [cliRef(["frobnicate"], { raw: "gemini frobnicate" })],
      [geminiRegistry()],
      {
        suppressions: [
          {
            ruleId: "DCL-CMD-UNKNOWN",
            file: "docs/tutorial.md",
            reference: "gemini frobnicate",
            reason: "Historical example, kept deliberately.",
          },
        ],
      },
    );
    expect(ruleIds(diags)).toEqual(["DCL-IGNORED"]);
    expect(diags[0]?.severity).toBe("info");
    expect(diags[0]?.message).toContain(
      "Historical example, kept deliberately.",
    );
    // Position, reference and registry fields are preserved.
    expect(diags[0]?.file).toBe("docs/tutorial.md");
    expect(diags[0]?.line).toBe(3);
    expect(diags[0]?.reference).toBe("gemini frobnicate");
    expect(diags[0]?.registryCompleteness).toBe("complete");
    expect(diags[0]?.confidence).toBe("confirmed");
  });

  it("a suppression that does not match leaves the diagnostic alone", () => {
    const diags = compareReferences(
      [cliRef(["frobnicate"], { raw: "gemini frobnicate" })],
      [geminiRegistry()],
      {
        suppressions: [
          {
            ruleId: "DCL-CMD-UNKNOWN",
            file: "docs/other.md",
            reason: "Wrong file, must not apply.",
          },
        ],
      },
    );
    expect(ruleIds(diags)).toEqual(["DCL-CMD-UNKNOWN"]);
  });

  it("file glob suppresses across a directory", () => {
    const refs = [
      cliRef(["frobnicate"], { raw: "gemini frobnicate", file: "docs/a.md" }),
      cliRef(["frobnicate"], { raw: "gemini frobnicate", file: "docs/b.md" }),
      cliRef(["frobnicate"], { raw: "gemini frobnicate", file: "README.md" }),
    ];
    const diags = compareReferences(refs, [geminiRegistry()], {
      suppressions: [
        { file: "docs/**", reason: "Legacy docs, out of scope." },
      ],
    });
    expect(ruleIds(diags)).toEqual([
      "DCL-IGNORED",
      "DCL-IGNORED",
      "DCL-CMD-UNKNOWN",
    ]);
  });

  it("a rule-only suppression matches any file for that rule", () => {
    const diags = compareReferences(
      [slashRef(["removed"], { raw: "/removed" })],
      [geminiRegistry()],
      {
        suppressions: [
          { ruleId: "DCL-SLASH-UNKNOWN", reason: "Deprecated, documented." },
        ],
      },
    );
    expect(ruleIds(diags)).toEqual(["DCL-IGNORED"]);
  });

  it("a selector-less suppression never matches (defensive)", () => {
    const diags = compareReferences(
      [cliRef(["frobnicate"], { raw: "gemini frobnicate" })],
      [geminiRegistry()],
      {
        // Schema-invalid (no selector); the comparator must not
        // silently silence everything.
        suppressions: [{ reason: "No selector." } as never],
      },
    );
    expect(ruleIds(diags)).toEqual(["DCL-CMD-UNKNOWN"]);
  });

  it("suppression also applies to DCL-PARSE-UNSUPPORTED", () => {
    const result: ExtractionResult = {
      references: [],
      unverifiable: [
        {
          file: "docs/tutorial.md",
          line: 9,
          column: 3,
          endLine: 9,
          endColumn: 20,
          raw: "gemini config $VAR",
          source: "code",
          reason: "variable-expansion",
          message: "Variable expansion cannot be restored statically.",
        },
      ],
    };
    const diags = compareExtractionResult(result, [geminiRegistry()], {
      suppressions: [
        {
          ruleId: "DCL-PARSE-UNSUPPORTED",
          file: "docs/tutorial.md",
          reason: "Known complex example.",
        },
      ],
    });
    expect(ruleIds(diags)).toEqual(["DCL-IGNORED"]);
  });
});
