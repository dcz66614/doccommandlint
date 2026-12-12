#!/usr/bin/env node
/**
 * verify-release.mjs — release validator (FIX-R1; replaces the T001 stub;
 * FIX-R2 adds the strict final-release mode).
 *
 * This is a real release gate, not a smoke check. It fails closed: any
 * failed check exits non-zero, and a section that cannot run prints an
 * explicit SKIP note instead of a false PASS — except in strict
 * final-release mode, where a missing input is itself a FAIL.
 *
 * Modes:
 * - Default (`node scripts/verify-release.mjs`): development-friendly.
 *   If the release package is not present yet, the manifest / SHA-256
 *   section is SKIPPED with a clear note, not passed.
 * - Strict final-release mode (`--strict`, alias `--final`): the mode
 *   the freeze procedure and `npm run verify:release:strict` use. A
 *   missing release package, a missing SHA256SUMS, or a missing
 *   RELEASE_MANIFEST.json FAILs (never SKIP). In addition, the whole
 *   release-package directory is walked and every file not listed in
 *   the manifest FAILs, except the explicit allowlist below.
 *   A strict run that passes therefore proves: the package exists, its
 *   hashes and manifest agree, and no unlisted file rides along.
 * - `--release-pkg <path>` overrides the release-package location
 *   (default: `../P043-doccommandlint` next to the repo root). It
 *   exists so the strict mode can be exercised against scratch copies
 *   (failure proofs) without touching the real package.
 *
 * Checks:
 *  (a) build result — dist/cli/index.js exists, is non-empty, parses
 *      (`node --check`), and is newer than the newest file under src/
 *      (a stale dist/ left behind by a failed/clean build FAILs);
 *  (b) package contents — `npm pack --dry-run` exits 0 (execFile, no shell);
 *  (c) SBOM — the SBOM the generator writes (SBOM.spdx.json at the repo
 *      root; falls back to the release package 03_source/SBOM.spdx.json)
 *      exists, parses as JSON, and its package count equals 1 (the project
 *      itself) + the unique name@version runtime closure recomputed from
 *      package-lock.json the same way scripts/generate-sbom.mjs does it;
 *  (d) manifest + SHA-256 — in the release package
 *      ../P043-doccommandlint (when present): every SHA256SUMS entry and
 *      every RELEASE_MANIFEST.json file entry is verified by bytes and
 *      SHA-256 (a listed file that mismatches or is missing FAILs), and
 *      the manifest's declared source.zip hash/bytes are verified. If the
 *      release package is not present yet, this section is SKIPPED with a
 *      clear note, not passed — unless `--strict` is given, in which case
 *      the missing package FAILs.
 *  (e) strict-only directory walk — every file under the release
 *      package must be listed in RELEASE_MANIFEST.json or be on the
 *      explicit allowlist below. An unlisted extra file FAILs.
 *
 * Dependency-free: node: stdlib only, no shell.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// CLI flags (FIX-R2): --strict / --final = strict final-release mode;
// --release-pkg <path> overrides the release-package location (proofs).
const argv = process.argv.slice(2);
const strict = argv.includes("--strict") || argv.includes("--final");
let releasePkgOverride = null;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--release-pkg" && argv[i + 1] !== undefined) {
    releasePkgOverride = path.resolve(argv[i + 1]);
    i += 1;
  }
}
const releasePkg =
  releasePkgOverride ?? path.resolve(root, "..", "P043-doccommandlint");

/**
 * Files that may exist in the release package without being listed in
 * RELEASE_MANIFEST.json (FIX-R2 strict walk allowlist). Exactly one
 * entry, with its reason — the allowlist is explicit, not a wildcard:
 *
 * - `07_release/RELEASE_MANIFEST.json` — the manifest cannot list
 *   itself: its own bytes (and therefore its SHA-256) would change the
 *   moment its own entry was added. It is verified separately by the
 *   freeze procedure (regenerated, then re-read and hashed).
 */
const MANIFEST_ALLOWLIST = new Set(["07_release/RELEASE_MANIFEST.json"]);

const failures = [];
const skips = [];

function ok(msg) {
  console.log(`ok: ${msg}`);
}

function fail(msg) {
  failures.push(msg);
  console.log(`FAIL: ${msg}`);
}

function skip(msg) {
  skips.push(msg);
  console.log(`SKIP: ${msg}`);
}

async function exists(p) {
  try {
    await access(p, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function sha256Of(p) {
  const data = await readFile(p);
  return createHash("sha256").update(data).digest("hex");
}

// ---------------------------------------------------------------- (a) build
const distEntry = path.join(root, "dist", "cli", "index.js");
let distStat = null;
try {
  distStat = await stat(distEntry);
  if (!distStat.isFile() || distStat.size === 0) {
    fail(`built CLI entry point is empty or not a file (${distEntry})`);
  } else {
    ok(`built CLI entry point exists (${distEntry}, ${distStat.size} bytes)`);
  }
} catch {
  fail(`built CLI entry point missing (dist/cli/index.js)`);
}

if (distStat) {
  try {
    await execFileAsync(process.execPath, ["--check", distEntry], { cwd: root });
    ok("built CLI entry point parses (node --check)");
  } catch (err) {
    const lines = (err.stderr ?? err.message).trim().split("\n").filter(Boolean);
    const detail = lines.find((l) => /SyntaxError|Error/.test(l)) ?? lines[0] ?? err.message;
    fail(`built CLI entry point does not parse (node --check): ${detail.trim()}`);
  }
}

async function newestMtimeMs(dir) {
  let newest = 0;
  async function walk(d) {
    for (const ent of await readdir(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) await walk(p);
      else if (ent.isFile()) {
        const s = await stat(p);
        if (s.mtimeMs > newest) newest = s.mtimeMs;
      }
    }
  }
  await walk(dir);
  return newest;
}

if (distStat) {
  try {
    const newestSrc = await newestMtimeMs(path.join(root, "src"));
    if (distStat.mtimeMs > newestSrc) {
      ok(`dist/cli/index.js is newer than the newest src/ file (dist ${new Date(distStat.mtimeMs).toISOString()} > src ${new Date(newestSrc).toISOString()})`);
    } else {
      fail(`stale build: dist/cli/index.js (${new Date(distStat.mtimeMs).toISOString()}) is NOT newer than the newest src/ file (${new Date(newestSrc).toISOString()}); rebuild before release`);
    }
  } catch (err) {
    fail(`could not compare dist/ against src/ mtimes: ${err.message}`);
  }
}

// ------------------------------------------------------- (b) npm pack dry-run
try {
  const { stdout, stderr } = await execFileAsync("npm", ["pack", "--dry-run"], { cwd: root });
  // `npm notice` lines (stderr) list the files that would be packed.
  const entries = `${stdout}\n${stderr}`.split("\n").filter((l) => /^npm notice \d+(\.\d+)?\s*(B|kB|MB)\s+\S/.test(l));
  const hasDistEntry = entries.some((l) => l.trimEnd().endsWith("dist/cli/index.js"));
  if (!hasDistEntry) {
    fail(`npm pack --dry-run exits 0 but dist/cli/index.js is NOT in the packed files (${entries.length} entries); the published package's bin would ship broken`);
  } else {
    ok(`npm pack --dry-run exits 0 (${entries.length} file entries listed, incl. dist/cli/index.js)`);
  }
} catch (err) {
  fail(`npm pack --dry-run failed: ${(err.stderr ?? err.stdout ?? err.message).trim().split("\n").slice(-3).join(" | ")}`);
}

// ------------------------------------------------------------------ (c) SBOM
let lock;
let rootPkg;
try {
  lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
  rootPkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  ok("package manifest and dependency lockfile parse as JSON");
} catch (err) {
  fail(`package manifest / lockfile unreadable: ${err.message}`);
}

if (lock && rootPkg) {
  // Recompute the runtime closure exactly as scripts/generate-sbom.mjs does:
  // BFS from the root `dependencies` over lock.packages.
  const packages = lock.packages ?? {};
  const closure = new Map();
  const queue = Object.keys(rootPkg.dependencies ?? {}).map((n) => `node_modules/${n}`);
  while (queue.length > 0) {
    const p = queue.shift();
    if (closure.has(p)) continue;
    const entry = packages[p];
    if (!entry) continue;
    closure.set(p, entry);
    for (const dep of [
      ...Object.keys(entry.dependencies ?? {}),
      ...Object.keys(entry.optionalDependencies ?? {}),
    ]) {
      const nested = `${p}/node_modules/${dep}`;
      queue.push(packages[nested] ? nested : `node_modules/${dep}`);
    }
  }
  const unique = new Set(
    [...closure.entries()].map(([installPath, entry]) => {
      const name = installPath.split("node_modules/").pop();
      return `${name}@${entry.version ?? "unknown"}`;
    }),
  );
  const expectedCount = 1 + unique.size; // +1: the project itself

  const sbomCandidates = [
    path.join(root, "SBOM.spdx.json"),
    path.join(releasePkg, "03_source", "SBOM.spdx.json"),
  ];
  let sbomPath = null;
  for (const cand of sbomCandidates) {
    if (await exists(cand)) {
      sbomPath = cand;
      break;
    }
  }
  if (!sbomPath) {
    // No SBOM at the repo root and none in the release package.
    // When the release package itself is present, that is a real
    // failure (the package must carry its SBOM). When the package is
    // absent too, there is nothing to check against: SKIP in default
    // mode (the documented "cannot run" case), FAIL in strict mode.
    if (await exists(releasePkg)) {
      fail("SBOM missing: neither SBOM.spdx.json (run: node scripts/generate-sbom.mjs) nor P043-doccommandlint/03_source/SBOM.spdx.json exists");
    } else if (strict) {
      fail("SBOM missing in strict final-release mode: no SBOM at the repo root and the release package is absent, so no SBOM can be checked");
    } else {
      skip("SBOM missing and the release package is absent; SBOM section not checked");
    }
  } else {
    try {
      const sbom = JSON.parse(await readFile(sbomPath, "utf8"));
      if (!Array.isArray(sbom.packages)) {
        fail(`SBOM has no packages array (${path.relative(root, sbomPath)})`);
      } else if (sbom.packages.length !== expectedCount) {
        fail(`SBOM package count mismatch (${path.relative(root, sbomPath)}): ${sbom.packages.length} packages, expected ${expectedCount} (1 project + ${unique.size} unique runtime name@version from package-lock.json)`);
      } else {
        ok(`SBOM parses as JSON and lists ${sbom.packages.length} packages = 1 project + ${unique.size} unique runtime name@version (${path.relative(root, sbomPath)})`);
      }
    } catch (err) {
      fail(`SBOM unreadable (${path.relative(root, sbomPath)}): ${err.message}`);
    }
  }
}

// ------------------------------------------------------- (d) manifest + SHA-256
// `manifestListedPaths` is filled when the manifest parses; section (e)
// (strict walk) uses it to catch files the manifest never lists.
let manifestListedPaths = null;
if (!(await exists(releasePkg))) {
  if (strict) {
    fail(`release package missing in strict final-release mode (${releasePkg}); refusing to PASS without the package to check`);
  } else {
    skip(`release package not present yet (${releasePkg}); manifest / SHA-256 section not checked`);
  }
} else {
  // SHA256SUMS (03_source/): "<sha256>  <filename>", filenames relative to 03_source/.
  const sumsPath = path.join(releasePkg, "03_source", "SHA256SUMS");
  if (!(await exists(sumsPath))) {
    if (strict) {
      fail(`03_source/SHA256SUMS missing in strict final-release mode; archive hashes cannot be verified`);
    } else {
      skip("03_source/SHA256SUMS not present in the release package; archive-hash section not checked");
    }
  } else {
    const lines = (await readFile(sumsPath, "utf8")).split("\n").map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const m = line.match(/^([0-9a-f]{64})\s+\*?(\S+)$/);
      if (!m) {
        fail(`SHA256SUMS has an unparsable line: ${line}`);
        continue;
      }
      const [, want, rel] = m;
      const p = path.join(releasePkg, "03_source", rel);
      if (!(await exists(p))) {
        fail(`SHA256SUMS lists missing file: 03_source/${rel}`);
        continue;
      }
      const got = await sha256Of(p);
      if (got !== want) fail(`SHA256SUMS mismatch: 03_source/${rel} (got ${got}, want ${want})`);
      else ok(`SHA256SUMS matches: 03_source/${rel}`);
    }
  }

  // RELEASE_MANIFEST.json (07_release/): files[] entries relative to the
  // release package root, each with bytes + sha256.
  const manifestPath = path.join(releasePkg, "07_release", "RELEASE_MANIFEST.json");
  if (!(await exists(manifestPath))) {
    if (strict) {
      fail(`07_release/RELEASE_MANIFEST.json missing in strict final-release mode; file inventory cannot be verified`);
    } else {
      skip("07_release/RELEASE_MANIFEST.json not present in the release package; manifest section not checked");
    }
  } else {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (err) {
      fail(`RELEASE_MANIFEST.json unreadable: ${err.message}`);
    }
    if (manifest) {
      if (!Array.isArray(manifest.files)) {
        fail("RELEASE_MANIFEST.json has no files array");
      } else {
        manifestListedPaths = new Set(
          manifest.files.map((e) => e.path),
        );
        let checked = 0;
        for (const entry of manifest.files) {
          const p = path.join(releasePkg, entry.path);
          if (!(await exists(p))) {
            fail(`manifest lists missing file: ${entry.path}`);
            continue;
          }
          const data = await readFile(p);
          if (data.length !== entry.bytes) {
            fail(`manifest byte-size mismatch: ${entry.path} (got ${data.length}, want ${entry.bytes})`);
            continue;
          }
          const got = createHash("sha256").update(data).digest("hex");
          if (got !== entry.sha256) {
            fail(`manifest SHA-256 mismatch: ${entry.path} (got ${got}, want ${entry.sha256})`);
            continue;
          }
          checked += 1;
        }
        if (checked === manifest.files.length) {
          ok(`RELEASE_MANIFEST.json: all ${checked} listed files match (bytes + SHA-256)`);
        } else {
          console.log(`info: RELEASE_MANIFEST.json: ${checked}/${manifest.files.length} listed files verified`);
        }
      }
      // Declared source.zip identity (top-level fields).
      if (manifest.source_zip_sha256) {
        const zipPath = path.join(releasePkg, "03_source", "source.zip");
        if (!(await exists(zipPath))) {
          fail("manifest declares source.zip but 03_source/source.zip is missing");
        } else {
          const got = await sha256Of(zipPath);
          const size = (await stat(zipPath)).size;
          if (got !== manifest.source_zip_sha256) fail(`source.zip SHA-256 mismatch (got ${got}, manifest wants ${manifest.source_zip_sha256})`);
          else if (manifest.source_zip_bytes !== undefined && size !== manifest.source_zip_bytes) fail(`source.zip byte-size mismatch (got ${size}, manifest wants ${manifest.source_zip_bytes})`);
          else ok(`source.zip matches manifest (SHA-256 + ${size} bytes)`);
        }
      }
    }
  }
}

// -------------------------------------------- (e) strict-only directory walk
// In strict final-release mode, walk the whole release package and require
// every file to be either listed in RELEASE_MANIFEST.json or on the
// explicit MANIFEST_ALLOWLIST. A stray file (a forgotten draft, a
// regenerated artifact, a second copy) must not ride along silently.
// Skipped entirely outside strict mode: before the freeze the package
// legitimately holds work-in-progress files the manifest does not cover.
if (strict && (await exists(releasePkg))) {
  if (manifestListedPaths === null) {
    fail("strict final-release mode: cannot walk the release package without a parsed RELEASE_MANIFEST.json");
  } else {
    const walked = [];
    async function walkRelease(dir) {
      for (const ent of await readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) await walkRelease(p);
        else if (ent.isFile()) {
          walked.push(path.relative(releasePkg, p).split(path.sep).join("/"));
        }
      }
    }
    try {
      await walkRelease(releasePkg);
    } catch (err) {
      fail(`strict final-release mode: could not walk the release package: ${err.message}`);
    }
    const extras = walked.filter(
      (rel) => !manifestListedPaths.has(rel) && !MANIFEST_ALLOWLIST.has(rel),
    );
    if (extras.length > 0) {
      fail(`strict final-release mode: ${extras.length} file(s) in the release package are NOT listed in RELEASE_MANIFEST.json and not on the allowlist: ${extras.join(", ")}`);
    } else {
      ok(`strict final-release mode: directory walk clean — all ${walked.length} files in the release package are listed in the manifest or on the allowlist (${MANIFEST_ALLOWLIST.size} allowlisted)`);
    }
  }
}

// ------------------------------------------------------------------- verdict
if (failures.length > 0) {
  console.error(`verify:release FAILED (${failures.length} check(s))`);
  process.exit(1);
}
console.log(`verify:release PASS (FIX-R1 release checks${strict ? ", strict final-release mode" : ""}${skips.length > 0 ? `; ${skips.length} section(s) skipped` : ""})`);
