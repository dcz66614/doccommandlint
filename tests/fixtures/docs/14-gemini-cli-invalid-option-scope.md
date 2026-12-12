# DocCommandLint corpus — file 14

## Option scope violations

Each option below is real, but only for a different subcommand: `--json`
belongs to `config list`, not to `config get`; `--force` belongs to
`extensions install`, not to `extensions list`.

```bash
gemini config get --json
gemini extensions list --force
gemini mcp list --scope project
gemini memory show --json
gemini auth login --json
gemini frobnicate --bogus
```
