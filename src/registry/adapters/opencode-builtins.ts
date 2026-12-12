/**
 * P043 DocCommandLint — OpenCode builtin slash-command coverage (FIX-R2 P1-R2-01,
 * extended FIX-R3 P1-R3-01 with versioned coverage).
 *
 * This file is the single source of truth for the "known built-in" names the
 * OpenCode adapter treats as possibly-real built-ins. Every list below is
 * VERSION-ANCHORED, not curated: each version's names are derived from one
 * pinned upstream source, and the derivation is reproducible from the
 * evidence named here.
 *
 * FIX-R3 version contract (P1-R3-01), completed FIX-R4 (P1-R4-01/02):
 * the adapter no longer applies one version's list to every target.
 * `resolveOpenCodeBuiltinCoverage()` picks the list for the target's
 * declared version when that version is pinned here (1.1.54, 1.19.1,
 * 2.5.0). Each pinned list is PROVEN COMPLETE across all three
 * surfaces (TUI + server + desktop/web app) — the app surface was
 * enumerated for every pinned version during FIX-R4 (see
 * handoff/FIX-R4/opencode-builtins-app-surfaces.md), so a pinned
 * target's builtin scope is complete and a name in no list of that
 * version can be a built-in of that version. When the target version
 * is unknown or not pinned, the adapter uses the fail-closed union
 * OPENCODE_KNOWN_BUILTIN_NAMES_ALL_VERSIONS (every name that was a
 * built-in in ANY pinned version, plus the four legacy names the
 * FIX-R1 curated list claimed but no pinned tag verifies) as a
 * POSITIVE-ONLY list — a name in the union may be a built-in, but a
 * name outside it may still be a built-in of the true (unpinned)
 * version, so no deterministic UNKNOWN is ever drawn from the union
 * (FIX-R4 P1-R4-02; the comparator gates UNKNOWN on builtin
 * completeness). No pin is recorded then.
 *
 * Pinned sources
 *   Repository (all versions): anomalyco/opencode
 *   (the old sst/opencode URL 301-redirects here)
 *   - v2.5.0, released 2026-12-09 (repo CHANGELOG at the tag commit)
 *     Commit:     e6b216fd824d02493c7696e0dd012ddead3e6135
 *     Retrieved:  2026-12-10
 *     Tarball:    https://codeload.github.com/anomalyco/opencode/tar.gz/refs/tags/v2.5.0
 *     Tarball SHA-256: db0a2058e44a694dad241f471f0bbd32944f690b5fd56fe02ea1718c8e8c9adf
 *     (95,667,400 bytes, 17,847 entries — verified locally during FIX-R2;
 *     kept at handoff/FIX-R2/upstream/opencode-2.5.0.tar.gz.)
 *   - v1.19.1, released 2026-10-15 (GitHub API; no CHANGELOG in the tarball)
 *     Commit:     4a929747483f9e19b05c7cf944fc0aca6e5111b0
 *     Retrieved:  2026-12-10
 *     Tarball:    https://codeload.github.com/anomalyco/opencode/tar.gz/refs/tags/v1.19.1
 *     Tarball SHA-256: d96b32749ab8e96fa553086d9d03c0356022a3af312911ed065bd69f22c261be
 *     (74,723,706 bytes — verified locally during FIX-R3;
 *     kept at handoff/FIX-R3/upstream/opencode-1.19.1.tar.gz.)
 *   - v1.1.54, released 2026-02-10 (GitHub API; no CHANGELOG in the tarball)
 *     Commit:     1d11a0adfd145302a158d6afa75660f45d82a5a9
 *     Retrieved:  2026-12-10
 *     Tarball:    https://codeload.github.com/anomalyco/opencode/tar.gz/refs/tags/v1.1.54
 *     Tarball SHA-256: a480e8dd2386bb35292d481dbdc947ba746af83296b9600fe9874d4f78213aea
 *     (81,600,224 bytes — verified locally during FIX-R3;
 *     kept at handoff/FIX-R3/upstream/opencode-1.1.54.tar.gz.)
 *   Full per-version derivation notes: handoff/FIX-R2/opencode-builtins-v2.5.0.md
 *   (v2.5.0) and handoff/FIX-R3/opencode-builtins-v1-versions.md (v1.1.54, v1.19.1).
 *
 * How the v2.5.0 list was derived (exhaustive, from the tarball — not a web search):
 *   - TUI surface (50 names): every `slash:` registration in
 *     packages/tui/src (app.tsx, routes/session/index.tsx,
 *     component/prompt/index.tsx, feature-plugins/*, component/session-frame.tsx),
 *     including aliases and conditional registrations. The mini interface
 *     (packages/tui/src/mini) adds no new names (compact, new, editor, settings).
 *   - Server surface (3 names): the hard-coded commands in
 *     packages/core/src/plugin/command.ts (init, review) and
 *     packages/core/src/plugin/goal.ts (goal). The dynamic MCP prompt
 *     commands in command.ts (names of the form `server:prompt`) are NOT
 *     built-ins: they depend on the user's MCP servers, so they are not listed.
 *   - Desktop/web app surface (3 names): the slash commands in packages/app
 *     (the desktop/web "Console") that do NOT appear in the TUI:
 *     agent, model, mcp (packages/app/src/composer/commands.tsx and
 *     packages/app/src/session/commands/use-session-commands.tsx).
 *     These are real OpenCode v2.5.0 built-ins on a second interface of the
 *     same product; a document referencing /model plausibly targets the app.
 *     FIX-R4 verified this app list COMPLETE (it was only "spotted" in
 *     FIX-R2): the full app enumeration is 14 names — composer/commands.tsx
 *     (model, usage, connect, reload, agent), session/commands/
 *     use-session-commands.tsx (new, undo, redo, compact, fork, export,
 *     open, mcp), session/timeline/message-timeline.tsx (rename) — of
 *     which only agent, mcp, model are app-only. See
 *     handoff/FIX-R4/opencode-builtins-app-surfaces.md §3.
 *     `runtime/plugin/commands.tsx` publishes plugin-contributed commands
 *     dynamically (not static built-ins) and is excluded, like TUI user
 *     plugins.
 *
 * How the v1 lists were derived (same method, adapted to each version's
 * registration mechanism — see handoff/FIX-R3/opencode-builtins-v1-versions.md
 * for TUI+server and handoff/FIX-R4/opencode-builtins-app-surfaces.md for app):
 *   - v1.1.54 (41 names): legacy `command.register` with nested
 *     `slash: { name }` in the monolith packages/opencode/src (TUI app 15,
 *     session 15, prompt 2) + server `command/index.ts` (init, review)
 *     + app `packages/app/src/pages/session/use-session-commands.tsx`
 *     (13 names) and `packages/app/src/pages/layout.tsx` (`workspace`).
 *     App-only names: agent, mcp, model, open, steps, terminal,
 *     workspace.
 *     `/share` is alive here (routes/session/index.tsx L323–325, copy-share-link
 *     behaviour; `/unshare` beside it). There is no `goal` yet.
 *   - v1.19.1 (49 names): keymap-layer commands with flat `slashName:` /
 *     `slashAliases:` in packages/tui/src (app 23, session 13, prompt 4,
 *     feature-plugins 1: `diff`) + server `packages/core/src/plugin/command.ts`
 *     (init, review) + app `packages/app/src/pages/session/
 *     use-session-commands.tsx` (9 names), `use-composer-commands.tsx`
 *     (model, agent) and `pages/layout.tsx` (`workspace`).
 *     App-only names: agent, mcp, model, open, terminal, workspace.
 *     `/share` and `/unshare` are GONE: Session Sharing was
 *     discontinued — the share service fails every call with
 *     "Session sharing has been discontinued" (packages/opencode/src/share/session.ts).
 *     `/plugins` is palette-only here (no slash); it gains its slash by v2.5.0.
 *
 * Count reconciliation (FIX-R3): the FIX-R3 research note says "52 verified
 * names at v2.5.0" and guesses P043's 56-name list contains 4 unverified
 * names. That note miscounts: its own diff table lists 53 TUI+server names
 * for v2.5.0 (its "added v1.19.1 → v2.5.0" list of 20 omits `terminal`,
 * which the table itself marks present — and which FIX-R2 verified in the
 * tarball at packages/tui/src/component/session-frame.tsx:258, and GPT R3
 * independently counted). Correct arithmetic: v1.19.1 43 TUI+server − 11
 * removed + 21 added (the listed 20 + `terminal`) = 53 TUI+server; + 3
 * app-surface names (agent, mcp, model — FIX-R4 verified the v2.5.0 app
 * enumeration complete; the v1 research has now also enumerated both v1
 * app surfaces) = 56. (FIX-R4: the v1.19.1 total is now 49 — 43
 * TUI+server + 6 app-only — and v1.1.54 is 41 — 34 TUI+server + 7
 * app-only; the arithmetic above is unchanged because it is about
 * TUI+server only.) P043's pinned 56-name list stands; `share`,
 * `unshare` and `summarize` are NOT in it (they are in
 * OPENCODE_REMOVED_BUILTIN_NAMES below).
 *
 * Conditional registrations are still built-ins. The following are registered
 * only when their condition holds, and are listed with that note:
 *   v2.5.0: highlights (app highlights enabled), update (updater open),
 *     restart (client restart available), find (find experiment),
 *     terminal (a session is available).
 *   v1.19.1: workspaces, warp (experimental workspaces flag), variants
 *     (hidden when the model has no variants), org (only when more than
 *     one switchable org), update (updater open).
 *   v1.1.54: no conditional entries in the enumerated sites.
 *
 * What these lists are NOT:
 *   - No single list is a superset across OpenCode 1.x and 2.x. The FIX-R1
 *     list was a curated 55-name superset; the R2 review caught that it
 *     missed /plugins, and a curated list cannot be audited. The names
 *     removed by the v2.5.0 re-derivation are listed in
 *     OPENCODE_REMOVED_BUILTIN_NAMES below with the reason each was dropped.
 *     The versioned pins replace the superset: a target's version selects
 *     its list, and the union is used only when the version is unknown.
 *   - They do NOT cover built-ins added after v2.5.0, or built-ins of a
 *     version that is not pinned here (e.g. v2.0.0–v2.4.x, v1.0.x–v1.1.53,
 *     v1.2.x–v1.19.0). A document written against such a version may
 *     reference a built-in no pinned list contains. That is why the
 *     union is POSITIVE-ONLY (FIX-R4 P1-R4-02): for an unversioned or
 *     unpinned target, an unmatched slash reference is reported
 *     UNVERIFIABLE — never UNKNOWN — because "not in the union" does
 *     not prove "not a built-in of the true version". Only a pinned
 *     target, whose list is proven complete, can yield a deterministic
 *     DCL-SLASH-UNKNOWN. When a new upstream version needs support,
 *     derive its list from the new tag and add a pin.
 *   - They do NOT cover user-installed plugin commands or user config
 *     commands: those are project-specific and belong in the custom scope.
 *   - They do NOT cover runtime-dynamic plugin commands (e.g. the
 *     v2.5.0 app `runtime/plugin/commands.tsx` passthrough, which
 *     publishes plugin-contributed slash names at runtime): those are
 *     not static built-ins of any version.
 *
 * Scope of the check: only the FIRST segment of a reference is matched
 * against these lists. `/plugins list` matches on `plugins`; the remaining
 * segments are subcommand/argument positions and are not checked here.
 */

/**
 * The pin anchoring a builtin list to one upstream version.
 * Recorded on every registry the adapter loads for a pinned target version,
 * so a reviewer can see exactly which upstream version the "known built-in"
 * judgement rests on.
 */
export interface OpenCodeBuiltinCoveragePin {
  /** Upstream version the list was derived from, e.g. "2.5.0". */
  pinnedVersion: string;
  /** Repository the list was derived from, e.g. "anomalyco/opencode". */
  source: string;
  /** Retrieval date (ISO date), e.g. "2026-12-10". */
  retrieved: string;
  /** Tag commit the tarball was downloaded from. */
  tagCommit: string;
  /** SHA-256 of the downloaded tag tarball. */
  tarballSha256: string;
}

export const OPENCODE_BUILTIN_COVERAGE_PIN: OpenCodeBuiltinCoveragePin = {
  pinnedVersion: "2.5.0",
  source: "anomalyco/opencode",
  retrieved: "2026-12-10",
  tagCommit: "e6b216fd824d02493c7696e0dd012ddead3e6135",
  tarballSha256:
    "db0a2058e44a694dad241f471f0bbd32944f690b5fd56fe02ea1718c8e8c9adf",
};

/** One upstream surface a builtin name was found on, with its source sites. */
export interface OpenCodeBuiltinSurface {
  /** "tui" | "server" | "app" — the product surface the name belongs to. */
  surface: "tui" | "server" | "app";
  /** Where the names come from, e.g. "packages/tui/src/app.tsx". */
  sourceFiles: readonly string[];
  /** First-segment builtin names found on this surface (sorted). */
  names: readonly string[];
}

/**
 * The pinned builtin names, grouped by surface. Line numbers are from the
 * v2.5.0 tag tarball (see the module header). The union of the three lists
 * is OPENCODE_KNOWN_BUILTIN_NAMES; the coverage test in
 * tests/registry/opencode/opencode.test.ts asserts the union, the count,
 * and the sorted/unique invariants, so a silent edit to either side fails.
 */
export const OPENCODE_BUILTIN_NAMES_BY_SURFACE: readonly OpenCodeBuiltinSurface[] =
  [
    {
      surface: "tui",
      sourceFiles: [
        "packages/tui/src/app.tsx",
        "packages/tui/src/routes/session/index.tsx",
        "packages/tui/src/component/prompt/index.tsx",
        "packages/tui/src/component/session-frame.tsx",
        "packages/tui/src/feature-plugins/prompt/btw.tsx",
        "packages/tui/src/feature-plugins/system/plugins.tsx",
        "packages/tui/src/feature-plugins/system/stats.tsx",
        "packages/tui/src/feature-plugins/system/diff-viewer.tsx",
      ],
      // app.tsx: sessions/resume/continue L797, new L807, clear L833,
      // open/projects/project L860, models L936, agents L981, usage L990,
      // mcps L999, variants/thinking/effort L1026, connect/login/auth L1051,
      // highlights L1064 (conditional), settings L1074, status L1083,
      // update L1094 (conditional), pair/web L1103, restart L1114 (conditional),
      // reload L1133, debug L1149, themes L1158, help L1189, exit/quit/q L1207;
      // routes/session/index.tsx: rename L1235, timeline L1250, find L1260
      // (conditional), fork L1273, compact L1290, undo L1314, redo L1342,
      // copy L1468, export L1541;
      // component/prompt/index.tsx: cd L302, editor L646, skills L679,
      // worktrees L718;
      // component/session-frame.tsx: terminal L258 (conditional on a session);
      // feature-plugins: btw L58, plugins L340, stats L200, diff L1319.
      names: [
        "agents",
        "auth",
        "btw",
        "cd",
        "clear",
        "compact",
        "connect",
        "continue",
        "copy",
        "debug",
        "diff",
        "editor",
        "effort",
        "exit",
        "export",
        "find",
        "fork",
        "help",
        "highlights",
        "login",
        "mcps",
        "models",
        "new",
        "open",
        "pair",
        "plugins",
        "project",
        "projects",
        "q",
        "quit",
        "redo",
        "reload",
        "rename",
        "restart",
        "resume",
        "sessions",
        "settings",
        "skills",
        "stats",
        "status",
        "terminal",
        "themes",
        "thinking",
        "timeline",
        "undo",
        "update",
        "usage",
        "variants",
        "web",
        "worktrees",
      ],
    },
    {
      surface: "server",
      sourceFiles: [
        "packages/core/src/plugin/command.ts",
        "packages/core/src/plugin/goal.ts",
      ],
      // command.ts: init L31, review L32 (hard-coded in the editor.add loop
      // at L34/L51); goal.ts: goal L352-354. The dynamic MCP prompt
      // commands in command.ts (L58-60) are NOT built-ins (see header).
      names: ["goal", "init", "review"],
    },
    {
      surface: "app",
      sourceFiles: [
        "packages/app/src/composer/commands.tsx",
        "packages/app/src/session/commands/use-session-commands.tsx",
        "packages/app/src/session/timeline/message-timeline.tsx",
      ],
      // Desktop/web Console only (all other app slash names overlap the TUI):
      // composer/commands.tsx: model L115, agent L151;
      // use-session-commands.tsx: mcp L784.
      // FIX-R4 verified the app enumeration COMPLETE (14 names total;
      // the other 11 overlap the TUI: usage, connect, reload, new,
      // undo, redo, compact, fork, export, open, rename). See
      // handoff/FIX-R4/opencode-builtins-app-surfaces.md §3.
      // runtime/plugin/commands.tsx is dynamic (plugin-contributed),
      // not a static built-in — excluded.
      names: ["agent", "mcp", "model"],
    },
  ];

/**
 * The flat known-built-in list: the union of the per-surface lists above,
 * sorted, unique, 56 names. The comparator matches only the first segment
 * of a reference against this set.
 */
export const OPENCODE_KNOWN_BUILTIN_NAMES: readonly string[] = [
  "agent",
  "agents",
  "auth",
  "btw",
  "cd",
  "clear",
  "compact",
  "connect",
  "continue",
  "copy",
  "debug",
  "diff",
  "editor",
  "effort",
  "exit",
  "export",
  "find",
  "fork",
  "goal",
  "help",
  "highlights",
  "init",
  "login",
  "mcp",
  "mcps",
  "model",
  "models",
  "new",
  "open",
  "pair",
  "plugins",
  "project",
  "projects",
  "q",
  "quit",
  "redo",
  "reload",
  "rename",
  "restart",
  "resume",
  "review",
  "sessions",
  "settings",
  "skills",
  "stats",
  "status",
  "terminal",
  "themes",
  "thinking",
  "timeline",
  "undo",
  "update",
  "usage",
  "variants",
  "web",
  "worktrees",
];

/**
 * Names the FIX-R1 curated list contained that the v2.5.0 re-derivation
 * dropped, with the reason. Each was verified absent from every `slash:`
 * registration in packages/tui, packages/app, and the hard-coded server
 * commands of the v2.5.0 tag tarball. A deleted custom command of any of
 * these names is now reported UNKNOWN from a complete custom scope — which
 * is the correct verdict for a name that is not a v2.5.0 built-in.
 */
export const OPENCODE_REMOVED_BUILTIN_NAMES: readonly {
  name: string;
  reason: string;
}[] = [
  {
    name: "details",
    reason:
      "OpenCode 1.x TUI built-in only; no slash registration in v2.5.0 (tui/app/server).",
  },
  {
    name: "import",
    reason:
      "No slash registration in v2.5.0 (tui/app/server); the FIX-R1 entry came from a secondary source, not the pinned source.",
  },
  {
    name: "session",
    reason:
      "Singular of sessions; v2.5.0 registers only the plural (sessions, with resume/continue aliases). No singular registration exists.",
  },
  {
    name: "share",
    reason:
      "Removed in OpenCode v2 (sharing moved out of the TUI); no slash registration in v2.5.0.",
  },
  {
    name: "summarize",
    reason:
      "Not an alias of compact in v2.5.0; no slash registration in v2.5.0.",
  },
  {
    name: "theme",
    reason:
      "Singular of themes; v2.5.0 registers only the plural. No singular registration exists.",
  },
  {
    name: "unshare",
    reason:
      "Removed with share in OpenCode v2; no slash registration in v2.5.0.",
  },
];

/* ------------------------------------------------------------------ */
/* FIX-R3 P1-R3-01 — versioned coverage records                      */
/* ------------------------------------------------------------------ */

/**
 * One pinned upstream version's builtin coverage: its pin, its per-surface
 * name lists, and its flat sorted union. FIX-R4: every pinned version now
 * covers TUI + server + app (the v1 app surfaces were enumerated from the
 * pinned tarballs — see handoff/FIX-R4/opencode-builtins-app-surfaces.md),
 * so a pinned version's list is proven complete and its builtin scope is
 * complete. An unversioned/unpinned target uses the union instead, which
 * is positive-only (see resolveOpenCodeBuiltinCoverage).
 */
export interface OpenCodeVersionCoverage {
  /** The pin anchoring this version's list to its upstream tag. */
  pin: OpenCodeBuiltinCoveragePin;
  /** Per-surface name lists with source files (see module header). */
  namesBySurface: readonly OpenCodeBuiltinSurface[];
  /** Flat sorted union of namesBySurface (the version's known-built-in list). */
  knownNames: readonly string[];
}

export const OPENCODE_BUILTIN_COVERAGE_V1_1_54: OpenCodeVersionCoverage = {
  pin: {
    pinnedVersion: "1.1.54",
    source: "anomalyco/opencode",
    retrieved: "2026-12-10",
    tagCommit: "1d11a0adfd145302a158d6afa75660f45d82a5a9",
    tarballSha256:
      "a480e8dd2386bb35292d481dbdc947ba746af83296b9600fe9874d4f78213aea",
  },
  namesBySurface: [
    {
      surface: "tui",
      sourceFiles: [
        "packages/opencode/src/cli/cmd/tui/app.tsx",
        "packages/opencode/src/cli/cmd/tui/routes/session/index.tsx",
        "packages/opencode/src/cli/cmd/tui/component/prompt/index.tsx",
      ],
      // app.tsx L314 register: sessions/resume/continue, new/clear, models,
      // agents, mcps, connect, status, themes, help, exit/quit/q;
      // routes/session/index.tsx L315 register: share, rename, timeline,
      // fork, compact/summarize, unshare, undo, redo,
      // timestamps/toggle-timestamps, thinking/toggle-thinking, copy, export;
      // component/prompt/index.tsx: editor L237, skills L323.
      names: [
        "agents",
        "clear",
        "compact",
        "connect",
        "continue",
        "copy",
        "editor",
        "exit",
        "export",
        "fork",
        "help",
        "mcps",
        "models",
        "new",
        "q",
        "quit",
        "redo",
        "rename",
        "resume",
        "sessions",
        "share",
        "skills",
        "status",
        "summarize",
        "themes",
        "thinking",
        "timeline",
        "timestamps",
        "toggle-thinking",
        "toggle-timestamps",
        "undo",
        "unshare",
      ],
    },
    {
      surface: "server",
      sourceFiles: ["packages/opencode/src/command/index.ts"],
      // Command.Default: init L63, review L72. No goal command exists yet.
      names: ["init", "review"],
    },
    {
      surface: "app",
      sourceFiles: [
        "packages/app/src/pages/session/use-session-commands.tsx",
        "packages/app/src/pages/layout.tsx",
      ],
      // FIX-R4 P1-R4-01: the desktop/web Console surface, enumerated from
      // the v1.1.54 tag tarball (see
      // handoff/FIX-R4/opencode-builtins-app-surfaces.md §1).
      // use-session-commands.tsx: new L59, open L71, terminal L127,
      // steps L170, model L208, mcp L217, agent L226, undo L281,
      // redo L307, compact L332, fork L357, share L375, unshare L450;
      // layout.tsx: workspace L995 (disabled when no git project).
      // App-only names (not in the TUI+server list): agent, mcp, model,
      // open, steps, terminal, workspace.
      names: [
        "agent",
        "compact",
        "fork",
        "mcp",
        "model",
        "new",
        "open",
        "redo",
        "share",
        "steps",
        "terminal",
        "undo",
        "unshare",
        "workspace",
      ],
    },
  ],
  knownNames: [
    "agent",
    "agents",
    "clear",
    "compact",
    "connect",
    "continue",
    "copy",
    "editor",
    "exit",
    "export",
    "fork",
    "help",
    "init",
    "mcp",
    "mcps",
    "model",
    "models",
    "new",
    "open",
    "q",
    "quit",
    "redo",
    "rename",
    "resume",
    "review",
    "sessions",
    "share",
    "skills",
    "status",
    "steps",
    "summarize",
    "terminal",
    "themes",
    "thinking",
    "timeline",
    "timestamps",
    "toggle-thinking",
    "toggle-timestamps",
    "undo",
    "unshare",
    "workspace",
  ],
};

export const OPENCODE_BUILTIN_COVERAGE_V1_19_1: OpenCodeVersionCoverage = {
  pin: {
    pinnedVersion: "1.19.1",
    source: "anomalyco/opencode",
    retrieved: "2026-12-10",
    tagCommit: "4a929747483f9e19b05c7cf944fc0aca6e5111b0",
    tarballSha256:
      "d96b32749ab8e96fa553086d9d03c0356022a3af312911ed065bd69f22c261be",
  },
  namesBySurface: [
    {
      surface: "tui",
      sourceFiles: [
        "packages/tui/src/app.tsx",
        "packages/tui/src/routes/session/index.tsx",
        "packages/tui/src/component/prompt/index.tsx",
        "packages/tui/src/feature-plugins/system/diff-viewer.tsx",
      ],
      // app.tsx registerLayer: sessions/resume/continue, new/clear,
      // workspaces (experimental), models/mo, agents, mcps, variants,
      // connect, org/orgs/switch-org (conditional), status, update
      // (conditional), debug, themes, help, exit/quit/q;
      // routes/session/index.tsx sessionCommandList: rename, timeline,
      // fork, compact/summarize, undo, redo, timestamps/toggle-timestamps,
      // thinking/toggle-thinking, copy, export (NO share/unshare);
      // component/prompt/index.tsx: editor, skills, warp (experimental),
      // move; feature-plugins diff-viewer.tsx: diff.
      // /plugins is palette-only here (plugins.tsx registers plugins.list
      // with no slashName) — it gains its slash by v2.5.0.
      names: [
        "agents",
        "clear",
        "compact",
        "connect",
        "continue",
        "copy",
        "debug",
        "diff",
        "editor",
        "exit",
        "export",
        "fork",
        "help",
        "mcps",
        "models",
        "mo",
        "move",
        "new",
        "org",
        "orgs",
        "q",
        "quit",
        "redo",
        "rename",
        "resume",
        "sessions",
        "skills",
        "status",
        "summarize",
        "switch-org",
        "themes",
        "thinking",
        "timeline",
        "timestamps",
        "toggle-thinking",
        "toggle-timestamps",
        "undo",
        "update",
        "variants",
        "warp",
        "workspaces",
      ],
    },
    {
      surface: "server",
      sourceFiles: ["packages/core/src/plugin/command.ts"],
      // draft.update("init", ...) L14, draft.update("review", ...) L18.
      // No goal command exists yet.
      names: ["init", "review"],
    },
    {
      surface: "app",
      sourceFiles: [
        "packages/app/src/pages/session/use-session-commands.tsx",
        "packages/app/src/pages/session/use-composer-commands.tsx",
        "packages/app/src/pages/layout.tsx",
      ],
      // FIX-R4 P1-R4-01: the desktop/web Console surface, enumerated from
      // the v1.19.1 tag tarball (see
      // handoff/FIX-R4/opencode-builtins-app-surfaces.md §2).
      // use-session-commands.tsx: new L342, undo L355, redo L363,
      // compact L371, fork L379, export L387, open L411, terminal L440,
      // mcp L518; use-composer-commands.tsx: model L55, agent L70
      // (disabled when the agent picker is hidden); layout.tsx:
      // workspace L992 (disabled when no git project).
      // App-only names (not in the TUI+server list): agent, mcp, model,
      // open, terminal, workspace.
      names: [
        "agent",
        "compact",
        "export",
        "fork",
        "mcp",
        "model",
        "new",
        "open",
        "redo",
        "terminal",
        "undo",
        "workspace",
      ],
    },
  ],
  knownNames: [
    "agent",
    "agents",
    "clear",
    "compact",
    "connect",
    "continue",
    "copy",
    "debug",
    "diff",
    "editor",
    "exit",
    "export",
    "fork",
    "help",
    "init",
    "mcp",
    "mcps",
    "model",
    "models",
    "mo",
    "move",
    "new",
    "open",
    "org",
    "orgs",
    "q",
    "quit",
    "redo",
    "rename",
    "resume",
    "review",
    "sessions",
    "skills",
    "status",
    "summarize",
    "switch-org",
    "terminal",
    "themes",
    "thinking",
    "timeline",
    "timestamps",
    "toggle-thinking",
    "toggle-timestamps",
    "undo",
    "update",
    "variants",
    "warp",
    "workspace",
    "workspaces",
  ],
};

export const OPENCODE_BUILTIN_COVERAGE_V2_5_0: OpenCodeVersionCoverage = {
  pin: { ...OPENCODE_BUILTIN_COVERAGE_PIN },
  namesBySurface: OPENCODE_BUILTIN_NAMES_BY_SURFACE,
  knownNames: OPENCODE_KNOWN_BUILTIN_NAMES,
};

/** All pinned versions, keyed by exact version string. */
export const OPENCODE_BUILTIN_COVERAGE_BY_VERSION: Readonly<
  Record<string, OpenCodeVersionCoverage>
> = {
  "1.1.54": OPENCODE_BUILTIN_COVERAGE_V1_1_54,
  "1.19.1": OPENCODE_BUILTIN_COVERAGE_V1_19_1,
  "2.5.0": OPENCODE_BUILTIN_COVERAGE_V2_5_0,
};

/**
 * Names the FIX-R1 curated list claimed that NO pinned tag verifies as a
 * built-in (details, import, session, theme — see
 * OPENCODE_REMOVED_BUILTIN_NAMES; the other three removed names, share /
 * summarize / unshare, ARE verified v1 built-ins and already enter the
 * union through the v1 pins). These four are included in the unversioned
 * union below ONLY: for a target whose version is unknown, a name that was
 * once claimed as a built-in must not be reported UNKNOWN on a guess.
 * They are never in any pinned version's own list.
 */
export const OPENCODE_LEGACY_UNVERIFIED_BUILTIN_NAMES: readonly string[] = [
  "details",
  "import",
  "session",
  "theme",
];

function buildAllVersionsUnion(): readonly string[] {
  const names = new Set<string>();
  for (const coverage of Object.values(OPENCODE_BUILTIN_COVERAGE_BY_VERSION)) {
    for (const name of coverage.knownNames) names.add(name);
  }
  for (const name of OPENCODE_LEGACY_UNVERIFIED_BUILTIN_NAMES) {
    names.add(name);
  }
  return [...names].sort();
}

/**
 * Fail-closed union for targets whose OpenCode version is unknown or not
 * pinned: every name that was a built-in in ANY pinned version (v1.1.54,
 * v1.19.1, v2.5.0) plus the four legacy unverified names. Sorted, unique
 * (75 names after FIX-R4: the v1 app surfaces added `steps` and
 * `workspace` — the only app-only names not already in the union).
 *
 * This union is POSITIVE-ONLY (FIX-R4 P1-R4-02): a reference whose first
 * segment is in this union may be a built-in, so it is UNVERIFIABLE from
 * an unversioned target — never UNKNOWN. A name in NO list at all is
 * ALSO unverifiable from an unversioned target, because "not in the
 * union" does not prove "not a built-in of the true (unpinned)
 * version". Only a pinned version, whose list is proven complete, can
 * yield a deterministic UNKNOWN. The comparator enforces this by
 * gating UNKNOWN on builtin-scope completeness.
 */
export const OPENCODE_KNOWN_BUILTIN_NAMES_ALL_VERSIONS: readonly string[] =
  buildAllVersionsUnion();

/**
 * Resolve which known-built-in list applies to a scan target, given the
 * target's declared OpenCode version (FIX-R3 P1-R3-01, completed FIX-R4
 * P1-R4-01/02).
 *
 * - Exact match with a pinned version → that version's list + pin, and
 *   `builtinComplete: true`: the version's list is proven complete
 *   across TUI + server + app, so the comparator may draw a
 *   deterministic UNKNOWN for a name in neither the custom scope nor
 *   that version's list.
 * - Anything else (undefined, empty, or a version with no pin) →
 *   the fail-closed union + NO pin + `builtinComplete: false`: the
 *   union is positive-only, so the comparator must report every
 *   unmatched slash reference UNVERIFIABLE, never UNKNOWN.
 *
 * The returned `versionNote` is recorded on the registry's sources so a
 * reviewer can see which rule applied.
 */
export function resolveOpenCodeBuiltinCoverage(
  version: string | undefined,
): {
  knownBuiltinNames: readonly string[];
  builtinCoverage: OpenCodeBuiltinCoveragePin | undefined;
  /** True only when the version is pinned (list proven complete). */
  builtinComplete: boolean;
  versionNote: string;
} {
  const trimmed = version?.trim();
  if (trimmed !== undefined && trimmed.length > 0) {
    const coverage = OPENCODE_BUILTIN_COVERAGE_BY_VERSION[trimmed];
    if (coverage !== undefined) {
      return {
        knownBuiltinNames: coverage.knownNames,
        builtinCoverage: { ...coverage.pin },
        builtinComplete: true,
        versionNote:
          `target OpenCode version ${JSON.stringify(trimmed)} matches the ` +
          `pinned builtin list (${coverage.pin.source}@${coverage.pin.pinnedVersion}, ` +
          `tag ${coverage.pin.tagCommit.slice(0, 8)}); known built-in names are that version's list`,
      };
    }
    return {
      knownBuiltinNames: OPENCODE_KNOWN_BUILTIN_NAMES_ALL_VERSIONS,
      builtinCoverage: undefined,
      builtinComplete: false,
      versionNote:
        `target OpenCode version ${JSON.stringify(trimmed)} has no pinned ` +
        `builtin list; known built-in names are the fail-closed union across all pinned ` +
        `versions, and the registry makes no version claim — names that could be ` +
        `built-ins in some version are UNVERIFIABLE, never UNKNOWN`,
    };
  }
  return {
    knownBuiltinNames: OPENCODE_KNOWN_BUILTIN_NAMES_ALL_VERSIONS,
    builtinCoverage: undefined,
    builtinComplete: false,
    versionNote:
      `target OpenCode version is not declared; known built-in names are the ` +
      `fail-closed union across all pinned versions, and the registry makes no ` +
      `version claim — names that could be built-ins in some version are ` +
      `UNVERIFIABLE, never UNKNOWN`,
  };
}
