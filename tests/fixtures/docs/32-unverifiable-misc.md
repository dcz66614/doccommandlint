# DocCommandLint corpus — file 32

## Heredoc and other unverifiable lines

A heredoc line still yields the command written before the operator, and
the heredoc itself is unverifiable.

```bash
gemini config list <<EOF
--json
EOF
gemini config list && $OTHER_CMD
```
