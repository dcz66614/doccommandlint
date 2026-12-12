# DocCommandLint corpus — file 22

## Paths, not commands

Filesystem paths must never be mistaken for slash commands or for
invocations of the target executable.

```bash
./scripts/build.sh --release
/usr/local/bin/gemini --help
/home/sam/docs/guide.md
/docs/guide.md
/etc/hosts
/usr/bin/gemini
```

See `/docs/guide.md` for the guide, and `/etc/hosts` for host entries.
