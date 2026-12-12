# DocCommandLint

Check Markdown/MDX command references against a CLI registry — without
executing the documented commands.

When a CLI ships a new version, commands get renamed, moved or removed,
but the README, tutorials and command reference pages often still show
the old ones. A new user follows the docs and gets `Unknown command`.
DocCommandLint catches that drift before release: it extracts command
references from Markdown/MDX with a real AST, reconciles them against
the current command registry, and reports the ones the current version
no longer recognises — locally, offline, in CI.

## What it checks

- **CLI subcommands and options** — `gemini config list`,
  `gemini --help`, `--flag=value`, short-option grouping, per-command
  option scope. An option is only judged in the scope of the command
  it belongs to.
- **Slash commands** — `/shells`, `/team/review`, aliases. A slash
  command's trailing tokens are treated as free-text arguments, not
  options: slash commands have no option model.
- **Local anchors** — fragments in relative Markdown/MDX links
  (`[text](#heading)`) are checked against headings in the scanned
  documents. External links are out of scope; use lychee for those.

## Safety boundary

This is a static checker. It never runs anything it finds in the
documents it scans:

- Default scans start **no subprocesses** and never execute a
  documented shell command, slash command, MDX component or shell
  block — including `rm`, `deploy`, `git push` or OpenCode `!` blocks.
- No network access, no telemetry, no LLM at runtime. All scanning is
  local; only the output files you ask for are written.
- HTML reports escape scanned document content; scanned files are
  never treated as trusted HTML.

### `probeHelp`: not implemented in this version

The config schema accepts `probeHelp: { enabled: true,
executablePath, fixedArgs: ["--help"] }`, but **this version never
runs `--help` probing, even when enabled** (ADR-003). If you enable
it, the scan prints a warning to stderr (and carries it in the table
report) saying the configured executable is never started, and the
target's registry is built only from its manifest, help snapshots and
adapter — unmatched references stay `UNVERIFIABLE`. The warning does
not change the exit code, and the frozen JSON report schema has no
warnings field, so JSON reports do not embed it.

Probing was left out deliberately: the default "never spawn" boundary
is the tool's core safety invariant, and launching even a fixed
`--help` call means trusting the target program itself to be
side-effect free, which cannot be guaranteed. Any future probing
implementation must first revise ADR-003 and follow the full
constraints in the spec (fixed `["--help"]`, `execFile` with
`shell: false`, short timeout, output limits, minimal environment,
empty stdin).

## Install

Requires Node.js 24.x.

```bash
npm install -g doccommandlint
# or, in a repository:
npm install --save-dev doccommandlint
```

From source:

```bash
npm ci
npm run build
node dist/cli/index.js --version
```

## Usage

Create `.doccommandlint.json` in your repository root (see
[Configuration](#configuration)), then:

```bash
# Scan the documents listed in the config
doccommandlint scan

# Scan specific paths instead
doccommandlint scan docs/ README.md

# JSON report only
doccommandlint scan --format json --out artifacts/doccommandlint.json

# Terminal + JSON + offline HTML report
doccommandlint scan --format table,json,html --out artifacts/doccommandlint

# Check a registry manifest before using it
doccommandlint registry validate ./doccommandlint.registry.json
```

### Exit codes

| Code | Meaning |
|-----:|---------|
| 0 | Scan succeeded, no deterministic errors |
| 1 | Deterministic document-command errors found |
| 2 | Config, input or schema invalid |
| 3 | Registry read failure, or required target information unavailable |

`UNVERIFIABLE` results never cause exit code 1 on their own; they
are listed in the report so you can resolve them by completing the
registry.

### Diagnostics

| Rule ID | Meaning | Default severity |
|---|---|---|
| `DCL-CMD-UNKNOWN` | CLI subcommand not present in a complete registry | error |
| `DCL-OPTION-UNKNOWN` | Option not present in its command's scope | error |
| `DCL-SLASH-UNKNOWN` | Slash command not present in a complete slash registry | error |
| `DCL-ANCHOR-MISSING` | Local Markdown/MDX fragment has no matching heading | warning |
| `DCL-REGISTRY-INCOMPLETE` | Registry is too incomplete to prove a command missing | info |
| `DCL-PARSE-UNSUPPORTED` | Command syntax is outside the supported subset | info |
| `DCL-IGNORED` | Reference matched an explicit suppression | info |

Every diagnostic carries the rule ID, file, line and column, the
original reference text, the target CLI, the registry version and
source, the registry completeness, and a confidence
(`confirmed` / `unverifiable`).

Example output for a removed slash command:

```text
DCL-SLASH-UNKNOWN  docs/tutorial.md:3:5
  target: gemini
  reference: /shells
  registry: gemini source adapter (complete)
  reason: slash command and aliases not found in current registry
```

## Configuration

`.doccommandlint.json` (a full example is in
`.doccommandlint.example.json`):

```json
{
  "schemaVersion": 1,
  "documents": ["README.md", "docs/**/*.md", "docs/**/*.mdx"],
  "targets": [
    {
      "id": "gemini",
      "executable": "gemini",
      "aliases": ["gemini"],
      "adapter": "gemini",
      "sourceRoot": ".",
      "helpSnapshot": "fixtures/gemini-help.txt",
      "probeHelp": false
    },
    {
      "id": "opencode",
      "executable": "opencode",
      "adapter": "opencode",
      "version": "2.5.0",
      "sourceRoot": ".",
      "helpSnapshot": "fixtures/opencode-help.txt",
      "probeHelp": false
    }
  ],
  "anchors": {
    "enabled": true,
    "scope": "repository"
  },
  "suppressions": []
}
```

A suppression needs a `reason` and at least one selector (rule,
file, or reference). Suppressed references are reported as
`DCL-IGNORED` with the reason kept, never silently dropped.

## Registry sources and completeness

DocCommandLint builds each target's registry from, in priority order:

1. **Static adapters** — the Gemini CLI adapter statically parses
   TypeScript command definitions (`name`, `altNames`) from a
   configured source root; the OpenCode adapter reads project
   `.opencode/commands/**/*.md` file names and `opencode.json` /
   `opencode.jsonc` `commands` configuration. Neither adapter runs
   the target CLI or loads its code.
2. **Help snapshots** — `--help` text you provide, per command if
   needed. A snapshot proves what it shows; a subcommand entry
   proves the subcommand exists, not its full option set.
3. **Explicit manifests** — a `doccommandlint.registry/v1` JSON file
   for CLIs no adapter can read. A manifest that claims `complete`
   is taken at the maintainer's word.
4. **Optional help probing** — accepted in config, **not implemented**
   in this version; see [probeHelp](#probehelp-not-implemented-in-this-version).

Completeness is recorded per target and per command scope as
`complete` / `partial` / `unknown`, never as one global boolean:

- Only a `complete` scope may produce a deterministic `UNKNOWN`
  error. Anything missing from a `partial` or `unknown` scope is
  reported as `UNVERIFIABLE` (`DCL-REGISTRY-INCOMPLETE`), not as an
  error.
- When sources are merged, a coverage gap in any source (for
  example, an adapter that cannot see built-in commands) keeps the
  merged registry at most `partial` unless another source provably
  closes that exact gap. Help snapshots can close each other's
  entry-level gaps; adapters and manifests cannot claim a gap closed
  that they do not cover.

## Reports

- **Table** (default): terminal diagnostics with file, line, column,
  rule, reference and registry evidence.
- **JSON** (`doccommandlint.report/v1`): machine-readable report with
  `toolVersion`, `schemaVersion`, `scanTimestamp`, `configHash`,
  targets, registry sources, files scanned, references extracted,
  diagnostics and metrics. Paths are relative to the scan root.
  Metrics never include Precision/Recall for a production scan —
  those are only computed by the test oracle over labelled fixtures.
- **HTML**: a single self-contained offline file — no remote fonts,
  scripts, icons or CDN. Filter diagnostics by file, rule, target or
  severity; each entry shows the original document snippet and the
  registry evidence for the command.

## Known limitations

These are recorded limitations of version 0.1.0, not bugs to be
worked around silently:

- **Historical and deprecated examples need suppressions.** The
  extractor has no "this is a historical example" marker, so a
  removed command shown as a historical example is reported like any
  other unknown command. Add an explicit suppression with a reason
  (see Configuration) instead of relying on the tool to guess.
- **Synthetic-registry tests do not equal real-adapter coverage.**
  The corpus and golden tests prove the *comparator* on registries
  handed to it (including synthetic complete ones): `/resume save
  decision-point` is valid there. They do **not** prove the Gemini
  (or OpenCode) adapter recovers the real upstream command tree —
  upstream composes commands dynamically (`.map` over a base list,
  cross-file references such as `/resume` in `chatCommand.ts`
  outside the scanned directory). Where the adapter cannot recover
  the tree statically it records a gap, downgrades the registry to
  `partial`, and the reference is reported `UNVERIFIABLE`, never
  guessed valid or unknown (see `tests/registry/gemini/fix-r2-05.test.ts`).
- **The OpenCode known-built-in list is version-aware, not one list
  for every target.** Each target declares its OpenCode version in
  the config (`version`, e.g. `"1.1.54"` / `"1.19.1"` / `"2.5.0"`),
  and the adapter uses the pinned list for that version, derived from
  that version's tag tarball (`anomalyco/opencode`; see
  `src/registry/adapters/opencode-builtins.ts`): v1.1.54 has 41 names
  (tag commit `1d11a0ad…`, tarball SHA-256 `a480e8dd…`), v1.19.1 has
  49 (tag commit `4a929747…`, tarball SHA-256 `d96b3274…`), v2.5.0 has
  56 across the TUI (50), server (3) and desktop-app (3) surfaces
  (tag commit `e6b216fd…`, tarball SHA-256 `db0a2058…`), all retrieved
  2026-12-10. Every pinned list is proven complete across all three
  surfaces (TUI + server + desktop/web app) — the v1 app surfaces
  were enumerated from the pinned tarballs during FIX-R4
  (`handoff/FIX-R4/opencode-builtins-app-surfaces.md`), and the
  v2.5.0 app enumeration was verified complete at the same time
  (it was only "spotted" before). A target whose version is not
  declared, or is not pinned, uses the fail-closed union across all
  pinned versions (75 names: every name that was a built-in in any
  pinned version, plus `details`, `import`, `session` and `theme`,
  which an earlier curated list claimed but no pinned tag verifies)
  and records NO pin. The union is POSITIVE-ONLY: a name in it may
  be a built-in, but a name outside it may still be a built-in of
  the true (unpinned) version — so on an unversioned/unpinned
  target EVERY unmatched slash reference is reported `UNVERIFIABLE`,
  never `DCL-SLASH-UNKNOWN`, even when the custom scope is complete
  and the name is in no pinned list. A deterministic
  `DCL-SLASH-UNKNOWN` is possible only with proven complete builtin
  coverage: a pinned target version, or a user-supplied complete
  combined registry/manifest. The pin is recorded on every registry
  the adapter loads for a pinned version
  (`slashScopeCoverage.builtinCoverage`), so the version the
  judgement rests on is visible instead of hidden. Consequence:
  to get a deterministic UNKNOWN for a deleted custom command, the
  target must declare its version. Re-derive the list from the new
  tag and add a pin when a new upstream version needs support.
  Names that were built-ins only in OpenCode 1.x (`share`, `unshare`,
  `summarize`, `timestamps`, `toggle-thinking`, `toggle-timestamps`,
  `mo`, `move`, `org`, `warp`, `workspaces`) are listed only in their
  own version's pin and in the unversioned union — never in the
  v2.5.0 list.
- **Cross-file constants are not resolved** (Gemini adapter). A
  command `name` defined in another file is recorded as a registry
  gap and downgrades that scope to `partial` (fail-closed), rather
  than guessed.
- **Slash commands have no option model.** Text after a slash
  command is treated as free-text arguments; `--flag` after a slash
  command is never judged as an option.
- **Glob patterns do not support `[...]` character classes** in
  `documents` globs or suppression `file` globs; `[` is matched
  literally. `**`, `*` and `?` are supported.
- **Windows drive-letter paths** in report output are relative-ised
  only on Windows; a Windows-style absolute path that reaches a
  report generated on Linux is left as-is (basename only when it
  escapes the scan root). Reports generated on the same platform as
  the scan are unaffected.
- **Complex shell is `UNVERIFIABLE`, not an error.** Variable
  expansion, command substitution, unclosed quotes, heredocs and
  compound commands are reported as `DCL-PARSE-UNSUPPORTED`
  (info), never guessed and never upgraded to an error.
- **Shell syntax support is a subset.** Only simple `bash`/`sh`/`zsh`
  /`shell`/`console` fenced blocks and inline code are parsed;
  complex PowerShell is marked unverifiable.

## Prior work and honest scope

DocCommandLint is not the first tool to notice that documentation
drifts from code. DOCER (Tan, Wagner, Treude, 2023/2024) proposed
detecting stale code-element references in documentation, and
markdownlint, lychee and doctest each cover part of the neighbouring
space (Markdown rules, link checking, executable examples). This
tool's narrower cut is CLI-specific reconciliation: command paths,
per-command option scope and slash-command registries, checked
against a registry whose completeness is modelled explicitly. It
does not claim to be the first documentation-drift detector, and it
does not replace markdownlint, lychee or doctest.

The motivating case is a real one, with its limits stated plainly:
Gemini CLI issue #30396 (2026-11-21) describes `/shells` and its
alias `/bashes` remaining in tutorials and the command reference
after removal. The issue text itself says it was drafted in
preparation for a PR, with no linked PR — it is a reproducible
technical example of the failure mode, not evidence of how often
drift happens in general.

## Development

```bash
npm ci
npm run typecheck
npm run build
npm run test:run     # Vitest, single run
npm run test:coverage
npm run test:e2e     # Playwright (HTML report)
npm run lint
npm run verify:release
```

## Project

- P043 DocCommandLint, SPEC_VERSION 1.0.1, MIT licence.
- Full spec: `PROJECT_BOOK.md` / `IMPLEMENTATION_PLAN.md` (P043
  establishment folder; frozen, not part of this package).
- Security policy: `SECURITY.md`.
- Third-party notices: `THIRD_PARTY_NOTICES.md`.
- Design decisions: `docs/adr/` (notably ADR-003 on `probeHelp`).
