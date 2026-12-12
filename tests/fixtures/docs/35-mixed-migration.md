# DocCommandLint corpus — file 35

## Migration guide: version 2.0

The `config delete` subcommand was removed in version 2.0. Replace it with
`gemini config list` and edit the file by hand.

```bash
gemini config list
gemini config delete
gemini cfg list
```

The `/shells` slash command was also removed; use `/chat list` instead.
