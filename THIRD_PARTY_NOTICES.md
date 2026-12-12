# Third-Party Notices

DocCommandLint is MIT-licensed. This file lists the third-party packages
it depends on and their licences.

> **Status: finalised in T014 (version 0.1.0).** The direct-dependency
> list below is filled in from the installed `package-lock.json`.
> `shell-quote` was removed in T014 (R-05): it was declared but never
> imported — the shell tokenizer is a hand-written lexer, which the
> spec allows as an equivalent pure parser. The full transitive
> licence list is in `SBOM.spdx.json` (release package `03_source/`).

## Direct runtime dependencies

- commander — MIT
- jsonc-parser — MIT
- remark-gfm — MIT
- remark-mdx — MIT
- remark-parse — MIT
- typescript — Apache-2.0
- unified — MIT
- zod — MIT

## Direct development dependencies

- @playwright/test — Apache-2.0
- @types/node — MIT
- @vitest/coverage-v8 — MIT
- eslint — MIT
- tsx — MIT
- typescript-eslint — MIT
- vitest — MIT

Licence names above are the values declared in each package's own
`package.json` / licence file as installed. T014 re-verified every
runtime dependency for MIT-compatible distribution and records the full
transitive list in `SBOM.spdx.json`: 8 direct runtime dependencies
(7×MIT + typescript Apache-2.0).
