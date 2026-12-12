#!/usr/bin/env node
// Bump the version in all package.json files (root + workspaces) to the given
// semver version. Accepts "v0.2.0" or "0.2.0".
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+$/.test(version.replace(/^v/, ""))) {
  console.error("usage: node scripts/bump-version.mjs vX.Y.Z");
  process.exit(1);
}
const v = version.replace(/^v/, "");

const files = ["package.json",
  "packages/admin/package.json",
  "packages/mcp-server/package.json"];
for (const f of files) {
  const raw = readFileSync(f, "utf8");
  const d = JSON.parse(raw);
  if (d.version !== v) {
    d.version = v;
    writeFileSync(f, JSON.stringify(d, null, 2) + "\n");
    console.log(`bumped ${f} -> ${v}`);
  }
}
