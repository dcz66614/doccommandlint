#!/usr/bin/env node
/**
 * T014 SBOM generator — builds SBOM.spdx.json from the real lockfile.
 *
 * Runtime closure = packages reachable from the root `dependencies` in
 * package-lock.json (dev-only packages excluded). Licences are read
 * from each installed package's own package.json in node_modules.
 * Nothing is hard-coded: rerun after any dependency change.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const root = process.argv[2] ?? process.cwd();
const outPath = process.argv[3] ?? path.join(root, "SBOM.spdx.json");

const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
const rootPkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const packages = lock.packages ?? {};

// Resolve the runtime closure from the lockfile graph.
const closure = new Map(); // install path -> lock entry
const queue = Object.keys(rootPkg.dependencies ?? {}).map(
  (name) => `node_modules/${name}`,
);
while (queue.length > 0) {
  const p = queue.shift();
  if (closure.has(p)) continue;
  const entry = packages[p];
  if (!entry) {
    console.error(`WARN: lockfile has no entry for ${p}; skipping`);
    continue;
  }
  closure.set(p, entry);
  for (const dep of [
    ...Object.keys(entry.dependencies ?? {}),
    ...Object.keys(entry.optionalDependencies ?? {}),
  ]) {
    // Nested install wins over a hoisted one when the parent has it.
    const nested = `${p}/node_modules/${dep}`;
    queue.push(packages[nested] ? nested : `node_modules/${dep}`);
  }
}

// Cross-check against the actually installed tree (npm ci must have run).
let listed;
try {
  listed = execFileSync(
    "npm",
    ["ls", "--omit=dev", "--all", "--parseable"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((abs) => path.relative(root, abs))
    .filter((rel) => rel !== "" && rel !== ".");
} catch {
  listed = [];
}
const installedSet = new Set(listed);
const missing = [...closure.keys()].filter((p) => !installedSet.has(p));
if (missing.length > 0) {
  console.error(`WARN: ${missing.length} lockfile runtime package(s) not in npm ls output: ${missing.join(", ")}`);
}

function licenseOf(installPath) {
  const pkgPath = path.join(root, installPath, "package.json");
  if (!existsSync(pkgPath)) return "NOASSERTION";
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof pkg.license === "string") return pkg.license;
    if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
    if (Array.isArray(pkg.licenses)) {
      return pkg.licenses.map((l) => (typeof l === "string" ? l : l.type)).filter(Boolean).join(" AND ") || "NOASSERTION";
    }
    return "NOASSERTION";
  } catch {
    return "NOASSERTION";
  }
}

const byNameVersion = new Map(); // "name@version" -> { name, version, licenses:Set, locations:Set, paths:Set }
for (const [installPath, entry] of [...closure.entries()].sort()) {
  const pkgPath = path.join(root, installPath, "package.json");
  let name = installPath.split("node_modules/").pop();
  let version = entry.version ?? "unknown";
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      name = pkg.name ?? name;
      version = pkg.version ?? version;
    } catch { /* keep lockfile values */ }
  }
  const key = `${name}@${version}`;
  if (!byNameVersion.has(key)) {
    byNameVersion.set(key, { name, version, licenses: new Set(), locations: new Set(), paths: new Set() });
  }
  const rec = byNameVersion.get(key);
  rec.licenses.add(licenseOf(installPath));
  if (entry.resolved) rec.locations.add(entry.resolved);
  rec.paths.add(installPath);
}

const spdxPackages = [...byNameVersion.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((rec, i) => {
    const license = [...rec.licenses].sort().join(" AND ") || "NOASSERTION";
    return {
      SPDXID: `SPDXRef-Package-${i + 1}`,
      name: rec.name,
      versionInfo: rec.version,
      downloadLocation: [...rec.locations].sort()[0] ?? "NOASSERTION",
      filesAnalyzed: false,
      licenseConcluded: license,
      licenseDeclared: license,
      copyrightText: "NOASSERTION",
      supplier: "NOASSERTION",
      comment: `Installed at: ${[...rec.paths].sort().join(", ")}`,
    };
  });

const doc = {
  spdxVersion: "SPDX-2.3",
  dataLicense: "CC0-1.0",
  SPDXID: "SPDXRef-DOCUMENT",
  name: `doccommandlint-${rootPkg.version}-sbom`,
  documentNamespace: `https://example.invalid/doccommandlint/sbom/${rootPkg.version}`,
  creationInfo: {
    created: new Date().toISOString(),
    creators: ["Tool: P043-T014-sbom-generator"],
    comment:
      "Runtime dependency closure computed from package-lock.json (root dependencies, transitive, dev excluded) and cross-checked against `npm ls --omit=dev --all`. Licences read from each installed package's own package.json.",
  },
  packages: [
    {
      SPDXID: "SPDXRef-Package-doccommandlint",
      name: "doccommandlint",
      versionInfo: rootPkg.version,
      downloadLocation: "NOASSERTION",
      filesAnalyzed: false,
      licenseConcluded: "MIT",
      licenseDeclared: "MIT",
      copyrightText: "NOASSERTION",
      supplier: "NOASSERTION",
    },
    ...spdxPackages,
  ],
  relationships: spdxPackages.map((p) => ({
    spdxElementId: "SPDXRef-Package-doccommandlint",
    relationshipType: "DEPENDS_ON",
    relatedSpdxElement: p.SPDXID,
  })),
};

import { writeFileSync } from "node:fs";
writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
console.log(`runtime closure: ${closure.size} installed path(s), ${byNameVersion.size} unique name@version`);
console.log(`wrote ${outPath}`);
const licenseCounts = {};
for (const p of spdxPackages) licenseCounts[p.licenseConcluded] = (licenseCounts[p.licenseConcluded] ?? 0) + 1;
console.log("licences:", JSON.stringify(licenseCounts));
