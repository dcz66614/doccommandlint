# DocCommandLint corpus — file 54

## More unverifiable lines

```bash
gemini config list \
  --json \
  --bogus
opencode run --model ${MODEL}
gemini stats --json | tee ${OUT:-stats.json}
```

Inline: `opencode run --model ${MODEL}` is also unverifiable.
