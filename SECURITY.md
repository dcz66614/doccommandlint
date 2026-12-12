# Security Policy

## Safety invariants

DocCommandLint is a static checker. It must never execute a command found
in the documents it scans:

1. Default scans start no subprocesses.
2. Documented shell commands, slash commands, MDX components and shell
   blocks are parsed as data only — never `eval`'d, never spawned.
3. **Optional `--help` probing (`probeHelp`) is not implemented in this
   version (ADR-003).** The config schema accepts `probeHelp:
   { enabled: true, executablePath, fixedArgs: ["--help"] }`, but the
   configured executable is never started, even when probing is
   enabled. Enabling it produces a warning (stderr, and in the table
   report) and leaves unmatched references `UNVERIFIABLE`. The
   probing described in earlier drafts — running the configured
   absolute executable path with the fixed argument `--help` via
   `execFile` with `shell: false`, a short timeout, output limits
   and minimal environment — is a design for a future version, not
   current behaviour. Any future implementation must first revise
   ADR-003 and follow those constraints in full; until then, no
   scan starts any target program. Even the future design would not
   be zero-risk: the probed program itself may have side effects,
   so probing must never become automatic.
4. HTML reports escape scanned document content; scanned files are never
   treated as trusted HTML.
5. No document, source path or report is uploaded; no telemetry; no
   network access at scan time.
6. Report paths are relative to the scan root; absolute paths that
   escape the scan root are reduced to their basename. (Known
   limitation: Windows drive-letter paths are only relative-ised
   when the report is generated on Windows; see README.)

## Reporting a vulnerability

If you find a violation of the invariants above (for example, a scanned
document causing a command to run, or unescaped content reaching the HTML
report), please report it through the project repository's issue tracker
with a minimal reproduction. Do not include real credentials or private
repository contents in the report.

## Status

Finalised in T014 for version 0.1.0, together with the release
packaging. The `probeHelp` wording in this file and in `README.md`
follows ADR-003: probing is accepted in config, warned about when
enabled, and never executed.
