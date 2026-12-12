# DocCommandLint corpus — file 02

## Gemini CLI aliases and subcommands

Aliases are registered in the synthetic registry: `cfg` for `config`,
`ext` for `extensions`, `mem` for `memory`.

```bash
gemini cfg list
gemini cfg list --json
gemini config set "theme" "dark"
gemini extensions list
gemini ext list
gemini extensions list --json
gemini extensions install "foo" --force
gemini extensions uninstall "foo"
gemini mcp list
gemini mcp add "server" --scope project
```
