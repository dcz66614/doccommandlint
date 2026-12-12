# DocCommandLint corpus — file 30

## Expansions are unverifiable

Variable and command expansions cannot be resolved statically.

```bash
gemini --model $MODEL
gemini config get $KEY
gemini config list $(cat cmds.txt)
gemini config list `cat cmds.txt`
```

Inline too: `gemini --model $MODEL` cannot be verified.
