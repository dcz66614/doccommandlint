# DocCommandLint corpus — file 31

## Compound commands and quotes are unverifiable

```bash
if gemini config list; then echo ok; fi
for c in list show; do gemini config $c; done
gemini config list "unclosed
gemini config list 'unclosed
gemini* config list
```
