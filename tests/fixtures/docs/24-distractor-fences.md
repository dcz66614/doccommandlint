# DocCommandLint corpus — file 24

## Unsupported fence languages

Code blocks in languages outside the supported shell set are not scanned,
even when they contain text that looks like a target command.

```python
gemini config delete
```

```json
{ "command": "gemini config delete" }
```

```yaml
run: gemini frobnicate
```

```text
gemini config delete
```

```
gemini config delete
```

    gemini config delete
