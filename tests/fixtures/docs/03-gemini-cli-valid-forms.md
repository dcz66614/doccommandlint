# DocCommandLint corpus — file 03

## Gemini CLI command forms

Prompts, chains, redirects, comments, environment prefixes and quoted
positional arguments are all part of the supported subset.

```bash
$ gemini config list
gemini config list | head -5
gemini config list > out.txt
gemini config list # show all settings
GEMINI_MODEL=gemini-2.5-pro gemini --help
gemini memory show
gemini mem show
gemini memory add "remember this"
gemini memory refresh
gemini stats
gemini stats --json
gemini ide
gemini auth login
gemini auth logout
```
