# DocCommandLint corpus — file 57

## Quoting edge cases

Quoted positional arguments never extend the subcommand path, so these
are all valid even though the same words unquoted would be unknown
subcommands.

```bash
gemini config get "theme"
gemini config set "theme" "dark"
gemini memory add 'remember this'
gemini extensions install "my ext" --force
opencode run --model "opus"
```
