# DocCommandLint corpus — file 25

## Comments and history

Shell comment lines are not commands, and a trailing comment is not part
of the command. History notes in prose are not references either.

```bash
# gemini config delete
gemini config list # was: gemini config delete
# opencode deploy
```

In version 1, the gemini config delete command removed entries. The old
guide told readers to run /shells every morning.
