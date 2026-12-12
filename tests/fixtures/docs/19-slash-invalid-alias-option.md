# DocCommandLint corpus — file 19

## Bad slash aliases and slash options

`/mems` is not the registered alias `mem`; `/memory delete`, `/chat delete`,
`/session delete` and `/team delete` name no registered subcommand; the
`/memory show` command exists; `--bogus` after it is a free-text argument,
not an option error (slash commands take no options; FIX-T013-R02).

```bash
/mems show
/memory delete
/chat delete
/session delete
/team delete
/memory show --bogus
```
