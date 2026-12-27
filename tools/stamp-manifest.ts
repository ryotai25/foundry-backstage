/**
 * Write a release's version and URLs into module.json.
 *
 *   node tools/stamp-manifest.ts <tag> <owner/repo>
 *
 * The tag is the version (a leading "v" is dropped). `manifest` points at the
 * latest release so Foundry can find updates; `download` points at this exact
 * release so an installed version always fetches its own archive.
 * `flags.hotReload` is for development and is left out.
 */
import { readFileSync, writeFileSync } from "node:fs";

const [tag, repository] = process.argv.slice(2);
if (tag === undefined || repository === undefined) {
  console.error("usage: node tools/stamp-manifest.ts <tag> <owner/repo>");
  process.exit(1);
}
const version = tag.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`The tag must be a version like 1.2.3 or v1.2.3, got: ${tag}`);
  process.exit(1);
}

const path = new URL("../module.json", import.meta.url);
const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
  console.error("module.json is not an object");
  process.exit(1);
}

const flags: unknown = "flags" in manifest ? manifest.flags : undefined;
if (typeof flags === "object" && flags !== null) {
  Reflect.deleteProperty(flags, "hotReload");
  if (Object.keys(flags).length === 0) Reflect.deleteProperty(manifest, "flags");
}

const base = `https://github.com/${repository}`;
const stamped = {
  ...manifest,
  version,
  url: base,
  manifest: `${base}/releases/latest/download/module.json`,
  download: `${base}/releases/download/${tag}/module.zip`,
  bugs: `${base}/issues`,
  changelog: `${base}/releases`,
};
writeFileSync(path, `${JSON.stringify(stamped, null, 2)}\n`);
console.log(`module.json stamped: ${version}`);
