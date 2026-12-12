# DocCommandLint corpus — file 48

## Pipes, chains and redirects

```bash
gemini config list | grep theme
gemini stats --json | head -1
opencode run && opencode models
gemini config list; gemini stats
gemini extensions list > extensions.txt
gemini config list 2> errors.txt
```
