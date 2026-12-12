# DocCommandLint corpus — file 29

## Line continuations are unverifiable

A trailing backslash means the command continues on the next line, so the
single line cannot be restored safely (T004 legacy rule).

```bash
gemini config list \
  --json
gemini extensions install "foo" \
  --force
```
