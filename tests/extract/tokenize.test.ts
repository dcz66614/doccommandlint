/**
 * P043 T004 — shell tokenizer unit tests.
 *
 * Covers the supported subset (simple commands, quotes, options,
 * chains, redirections, comments, env prefixes) and the unverifiable
 * cases (expansion, substitution, unclosed quotes, continuations,
 * heredocs, compound commands, globs in executable position).
 */

import { describe, expect, it } from "vitest";
import {
  stripLeadingAssignments,
  tokenizeShellLine,
} from "../../src/shell/tokenize.js";

function segmentsOf(line: string): string[][] {
  const out = tokenizeShellLine(line);
  if (!out.ok) throw new Error(`expected ok, got ${out.reason}`);
  return out.segments.map((s) => s.map((t) => t.value));
}

describe("tokenizeShellLine: simple commands", () => {
  it("splits bare words", () => {
    expect(segmentsOf("gemini --help")).toEqual([["gemini", "--help"]]);
  });

  it("keeps quoted words as single tokens", () => {
    expect(segmentsOf(`gemini --model 'gpt-6' "a b"`)).toEqual([
      ["gemini", "--model", "gpt-6", "a b"],
    ]);
  });

  it("handles backslash escapes", () => {
    expect(segmentsOf(String.raw`gemini --flag=a\ b`)).toEqual([
      ["gemini", "--flag=a b"],
    ]);
  });

  it("keeps a lone dollar literal", () => {
    expect(segmentsOf("gemini --price $")).toEqual([["gemini", "--price", "$"]]);
  });

  it("keeps a dollar literal inside single quotes", () => {
    expect(segmentsOf("gemini --msg '$HOME'")).toEqual([
      ["gemini", "--msg", "$HOME"],
    ]);
  });
});

describe("tokenizeShellLine: chains and redirections", () => {
  it("splits on |, &&, ||, ; and &", () => {
    expect(
      segmentsOf("gemini --help | grep config && opencode --version; echo done"),
    ).toEqual([
      ["gemini", "--help"],
      ["grep", "config"],
      ["opencode", "--version"],
      ["echo", "done"],
    ]);
  });

  it("does not split on operators inside quotes", () => {
    expect(segmentsOf(`gemini --msg "a | b"`)).toEqual([
      ["gemini", "--msg", "a | b"],
    ]);
  });

  it("drops redirections and their file words", () => {
    expect(segmentsOf("gemini --help > out.txt 2> err.log")).toEqual([
      ["gemini", "--help"],
    ]);
    expect(segmentsOf("gemini config list < in.txt")).toEqual([
      ["gemini", "config", "list"],
    ]);
  });

  it("truncates # comments that start a word", () => {
    expect(segmentsOf("gemini --help # show help")).toEqual([
      ["gemini", "--help"],
    ]);
    expect(segmentsOf("gemini --msg foo#bar")).toEqual([
      ["gemini", "--msg", "foo#bar"],
    ]);
  });
});

describe("tokenizeShellLine: unverifiable", () => {
  it.each([
    ["gemini --model $MODEL", "variable-expansion"],
    ["gemini --model ${MODEL}", "variable-expansion"],
    ["gemini --model $?", "variable-expansion"],
    ["gemini --msg $(whoami)", "command-substitution"],
    ["gemini --msg `whoami`", "command-substitution"],
    ["gemini --msg \"$HOME/x\"", "variable-expansion"],
    ["gemini --msg 'unterminated", "unclosed-quote"],
    ['gemini --msg "unterminated', "unclosed-quote"],
    ["gemini --help \\", "line-continuation"],
    ["gemini config list <<EOF", "heredoc"],
    ["gemini config list <<-EOF", "heredoc"],
    ["(gemini --help)", "compound-command"],
    ["gem* --help", "glob-expansion"],
  ])("marks %s as %s", (line, reason) => {
    const out = tokenizeShellLine(line);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toBe(reason);
  });

  it("splits a compound line into segments for the extractor to judge", () => {
    // The tokenizer itself is purely lexical: compound keywords are
    // detected one level up (extract.ts), not here.
    expect(segmentsOf("if gemini --help; then echo x; fi")).toEqual([
      ["if", "gemini", "--help"],
      ["then", "echo", "x"],
      ["fi"],
    ]);
  });

  it("does not mark a herestring as a heredoc", () => {
    expect(segmentsOf("gemini --msg <<< hello")).toEqual([
      ["gemini", "--msg"],
    ]);
  });

  it("does not mark a glob in an argument as unverifiable", () => {
    expect(segmentsOf("gemini config list *.md")).toEqual([
      ["gemini", "config", "list", "*.md"],
    ]);
  });
});

describe("stripLeadingAssignments", () => {
  it("drops NAME=value prefixes and export keywords", () => {
    const out = tokenizeShellLine("FOO=bar export BAZ=1 gemini --help");
    if (!out.ok) throw new Error("expected ok");
    const first = out.segments[0] as NonNullable<typeof out.segments>[0];
    expect(stripLeadingAssignments(first).map((t) => t.value)).toEqual([
      "gemini",
      "--help",
    ]);
  });
});

describe("splitSegments", () => {
  it("keeps empty segments for trailing operators", () => {
    expect(segmentsOf("gemini --help &")).toEqual([["gemini", "--help"], []]);
  });
});
