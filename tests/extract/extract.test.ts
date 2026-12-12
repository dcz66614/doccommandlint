/**
 * P043 T004 — command reference extraction tests.
 *
 * Fixtures live in tests/extract/fixtures/. Positions are asserted
 * exactly (1-based line/column) against the fixture text.
 */

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  extractDocument,
  extractDocumentFile,
} from "../../src/docs/extract.js";
import type { TargetConfig } from "../../src/core/types.js";

const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

const TARGETS: TargetConfig[] = [
  { id: "gemini", executable: "gemini", aliases: ["gm"], adapter: "gemini" },
  { id: "opencode", executable: "opencode", adapter: "opencode" },
];

describe("extractDocumentFile: basic.md", () => {
  it("extracts fenced and inline references with exact positions", async () => {
    const { references, unverifiable } = await extractDocumentFile(
      fixture("basic.md"),
      TARGETS,
    );
    expect(unverifiable).toEqual([]);
    expect(references).toEqual([
      {
        file: fixture("basic.md"),
        line: 3,
        column: 6,
        endLine: 3,
        endColumn: 13,
        raw: "/shells",
        kind: "slash",
        commandPath: ["shells"],
        options: [],
      },
      {
        file: fixture("basic.md"),
        line: 6,
        column: 1,
        endLine: 6,
        endColumn: 14,
        raw: "gemini --help",
        kind: "cli",
        executable: "gemini",
        commandPath: [],
        options: [{ name: "--help" }],
        targetId: "gemini",
      },
      {
        file: fixture("basic.md"),
        line: 7,
        column: 1,
        endLine: 7,
        endColumn: 19,
        raw: "gemini config list",
        kind: "cli",
        executable: "gemini",
        commandPath: ["config", "list"],
        options: [],
        targetId: "gemini",
      },
      {
        file: fixture("basic.md"),
        line: 16,
        column: 4,
        endLine: 16,
        endColumn: 17,
        raw: "gemini --help",
        kind: "cli",
        executable: "gemini",
        commandPath: [],
        options: [{ name: "--help" }],
        targetId: "gemini",
      },
    ]);
  });
});

describe("extractDocument: prompts, chains and options", () => {
  it("strips $, > and PS> prompts without executing anything", () => {
    const { references } = extractDocument(
      [
        "```bash",
        "$ gemini --help",
        "> opencode --version",
        "PS> gemini config list",
        "PS C:\\Users\\sam> gemini --help",
        "sam@pc:~$ opencode --help",
        "```",
        "",
      ].join("\n"),
      "prompts.md",
      TARGETS,
    );
    expect(references.map((r) => [r.line, r.raw, r.executable])).toEqual([
      [2, "gemini --help", "gemini"],
      [3, "opencode --version", "opencode"],
      [4, "gemini config list", "gemini"],
      [5, "gemini --help", "gemini"],
      [6, "opencode --help", "opencode"],
    ]);
    // Prompt-stripped columns point at the executable, not the prompt.
    expect(references[0]?.column).toBe(3);
    expect(references[1]?.column).toBe(3);
    expect(references[2]?.column).toBe(5);
    expect(references[4]?.column).toBe(11);
  });

  it("splits command chains into one reference per segment", () => {
    const { references } = extractDocument(
      "```bash\ngemini --help && opencode --version | grep x\n```\n",
      "chains.md",
      TARGETS,
    );
    expect(references.map((r) => r.raw)).toEqual([
      "gemini --help",
      "opencode --version",
    ]);
  });

  it("collects --flag=value and short options; bare words after options are args", () => {
    const { references } = extractDocument(
      "```bash\ngemini --model=gpt-6 -v config list extra --json\n```\n",
      "options.md",
      TARGETS,
    );
    expect(references).toHaveLength(1);
    expect(references[0]?.commandPath).toEqual([]);
    expect(references[0]?.options).toEqual([
      { name: "--model", value: "gpt-6" },
      { name: "-v" },
      { name: "--json" },
    ]);
  });

  it("stops option parsing at --", () => {
    const { references } = extractDocument(
      "```bash\ngemini config list -- --not-an-option\n```\n",
      "dashdash.md",
      TARGETS,
    );
    expect(references[0]?.commandPath).toEqual(["config", "list"]);
    expect(references[0]?.options).toEqual([]);
  });

  it("drops env prefixes and redirections, keeps the command", () => {
    const { references } = extractDocument(
      "```bash\nFOO=bar gemini --help > out.txt 2> err.log\n```\n",
      "env.md",
      TARGETS,
    );
    expect(references).toHaveLength(1);
    expect(references[0]?.raw).toBe("gemini --help");
  });

  it("matches aliases and records the target id", () => {
    const { references } = extractDocument(
      "```bash\ngm --help\n```\n",
      "alias.md",
      TARGETS,
    );
    expect(references[0]?.executable).toBe("gm");
    expect(references[0]?.targetId).toBe("gemini");
  });
});

describe("extractDocument: what is NOT extracted", () => {
  it("ignores prose, non-target CLIs, paths and other languages", () => {
    const { references, unverifiable } = extractDocument(
      [
        "# Guide",
        "",
        "Run gemini --help in your terminal and see /shells in the TUI.",
        "The file is at /usr/local/bin/gemini and docs/guide.md explains it.",
        "",
        "```bash",
        "git push origin main",
        "npm install",
        "./run.sh --help",
        "/usr/bin/gemini --help",
        "docs/guide.md",
        "rm -rf /tmp/danger",
        "```",
        "",
        "```python",
        "gemini --help",
        "```",
        "",
        "```",
        "gemini --help",
        "```",
        "",
        "See [the reference](./commands.md#shells).",
        "",
      ].join("\n"),
      "negative.md",
      TARGETS,
    );
    expect(references).toEqual([]);
    expect(unverifiable).toEqual([]);
  });

  it("does not mistake a single-segment system path for a slash command (FIX-T013-R03)", () => {
    const { references } = extractDocument(
      "Run `/usr` or `/etc` or `/bin` somewhere.\n",
      "syspath.md",
      TARGETS,
    );
    expect(references).toEqual([]);
  });

  it("does not mistake /docs/x.md or /usr/bin paths for slash commands", () => {
    const { references } = extractDocument(
      "Run `/docs/guide.md` and `/usr/bin/gemini` to see.\n",
      "paths.md",
      TARGETS,
    );
    expect(references).toEqual([]);
  });

  it("extracts nested slash commands from inline code", () => {
    const { references } = extractDocument(
      "Use `/mcp list` or `/project/my-cmd --flag` here.\n",
      "slash.md",
      TARGETS,
    );
    // FIX-T013-R02: tokens after a slash command are free-text
    // arguments, never options — `--flag` is not recorded.
    expect(references.map((r) => [r.kind, r.commandPath, r.options])).toEqual([
      ["slash", ["mcp", "list"], []],
      ["slash", ["project", "my-cmd"], []],
    ]);
  });

  it("does not extract a slash-looking token from a fenced path line", () => {
    const { references } = extractDocument(
      "```bash\n/usr/local/bin/opencode --help\n```\n",
      "fence-path.md",
      TARGETS,
    );
    expect(references).toEqual([]);
  });

  it("keeps slash positional arguments in the command path (FIX-R1 P1-R1-01)", () => {
    // The extractor records the full bare-word sequence; the registry-
    // aware split into command vs parameters happens in the comparator,
    // which is the only place that knows the registry.
    const { references } = extractDocument(
      "```bash\n/resume save decision-point\n/resume resume decision-point\n```\n",
      "slash-positional.md",
      TARGETS,
    );
    expect(references.map((r) => [r.kind, r.commandPath, r.options])).toEqual([
      ["slash", ["resume", "save", "decision-point"], []],
      ["slash", ["resume", "resume", "decision-point"], []],
    ]);
  });

  it("quoted positional arguments are not path segments (FIX-R1 P1-R1-01)", () => {
    const { references } = extractDocument(
      '```bash\n/changelog 1.2.0 added "New feature"\n/memory add "my note"\n```\n',
      "slash-quoted.md",
      TARGETS,
    );
    expect(references.map((r) => [r.kind, r.commandPath, r.options])).toEqual([
      ["slash", ["changelog", "1.2.0", "added"], []],
      ["slash", ["memory", "add"], []],
    ]);
  });
});

describe("extractDocument: OpenCode ! blocks and MDX", () => {
  it("parses ! shell lines as text only", () => {
    const { references } = extractDocument(
      "```bash\n!gemini --help\n! opencode --version\n```\n",
      "bang.md",
      TARGETS,
    );
    expect(references.map((r) => r.raw)).toEqual([
      "gemini --help",
      "opencode --version",
    ]);
  });

  it("extracts inline code inside MDX without executing components", () => {
    const { references, unverifiable } = extractDocument(
      [
        "import { Note } from './note';",
        "",
        "<Note title=\"tip\">Run `gemini --help` first.</Note>",
        "",
        "Use `/shells` in the TUI.",
        "",
        "{`opencode --version`}",
        "",
      ].join("\n"),
      "guide.mdx",
      TARGETS,
    );
    expect(unverifiable).toEqual([]);
    expect(references.map((r) => [r.line, r.raw])).toEqual([
      [3, "gemini --help"],
      [5, "/shells"],
    ]);
    // The `{`…`}` expression is source text, not a command node.
    expect(references.some((r) => r.line === 7)).toBe(false);
  });

  it("supports console and PowerShell fences", () => {
    const { references } = extractDocument(
      [
        "```console",
        "$ gemini --help",
        "```",
        "",
        "```powershell",
        "PS> opencode --version",
        "```",
        "",
      ].join("\n"),
      "shells.md",
      TARGETS,
    );
    expect(references.map((r) => r.raw)).toEqual([
      "gemini --help",
      "opencode --version",
    ]);
  });
});

describe("extractDocument: unverifiable", () => {
  it("reports complex shell as UNVERIFIABLE with reason codes", () => {
    const { references, unverifiable } = extractDocument(
      [
        "```bash",
        "gemini --model $MODEL",
        "gemini --msg $(whoami)",
        "gemini --help \\",
        "gemini config list <<EOF",
        "gemini --help",
        "EOF",
        "gemini --help",
        "```",
        "",
      ].join("\n"),
      "complex.md",
      TARGETS,
    );
    // Line 5 yields both: the command before `<<` is fully known, so it
    // is extracted; the heredoc itself is unverifiable. Line 6 is heredoc
    // body (data, not a command) and line 7 is the delimiter.
    expect(references.map((r) => r.line)).toEqual([5, 8]);
    expect(references[0]?.raw).toBe("gemini config list");
    expect(unverifiable.map((u) => [u.line, u.reason])).toEqual([
      [2, "variable-expansion"],
      [3, "command-substitution"],
      [4, "line-continuation"],
      [5, "heredoc"],
    ]);
    expect(unverifiable[0]?.raw).toBe("gemini --model $MODEL");
    expect(unverifiable[0]?.source).toBe("code");
  });

  it("reports a compound command as unverifiable, not as a reference", () => {
    const { references, unverifiable } = extractDocument(
      "```bash\nif gemini --help; then echo ok; fi\n```\n",
      "compound.md",
      TARGETS,
    );
    expect(references).toEqual([]);
    expect(unverifiable).toHaveLength(1);
    expect(unverifiable[0]?.reason).toBe("compound-command");
  });

  it("marks inline code with expansion as unverifiable", () => {
    const { references, unverifiable } = extractDocument(
      "Run `gemini --model $MODEL` now.\n",
      "inline-complex.md",
      TARGETS,
    );
    expect(references).toEqual([]);
    expect(unverifiable).toHaveLength(1);
    expect(unverifiable[0]?.reason).toBe("variable-expansion");
    expect(unverifiable[0]?.source).toBe("inlineCode");
    expect(unverifiable[0]?.line).toBe(1);
  });
});
