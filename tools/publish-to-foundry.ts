/**
 * Register a release with Foundry's package list (the Package Release API).
 *
 *   node tools/publish-to-foundry.ts <tag> <owner/repo>
 *
 * Reads id, version and compatibility from module.json, so run it after
 * stamp-manifest.ts. The token is the package's own "Package Release Token",
 * in FOUNDRY_RELEASE_TOKEN. Without it this does nothing, so forks can release.
 * FOUNDRY_DRY_RUN=true asks Foundry to validate without saving.
 */
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const ENDPOINT = "https://foundryvtt.com/_api/packages/release_version/";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [tag, repository] = process.argv.slice(2);
if (tag === undefined || repository === undefined) fail("usage: node tools/publish-to-foundry.ts <tag> <owner/repo>");

const token = process.env["FOUNDRY_RELEASE_TOKEN"] ?? "";
if (token === "") {
  console.log("FOUNDRY_RELEASE_TOKEN is not set: not registering with Foundry's package list.");
  process.exit(0);
}
const dryRun = process.env["FOUNDRY_DRY_RUN"] === "true";

const manifest: unknown = JSON.parse(readFileSync(new URL("../module.json", import.meta.url), "utf8"));
if (typeof manifest !== "object" || manifest === null) fail("module.json is not an object");
const text = (source: object, key: string): string => {
  const value: unknown = key in source ? (source as Record<string, unknown>)[key] : undefined;
  if (typeof value !== "string" || value === "") fail(`module.json has no ${key}`);
  return value;
};
const compatibility: unknown = "compatibility" in manifest ? manifest.compatibility : undefined;
if (typeof compatibility !== "object" || compatibility === null) fail("module.json has no compatibility");

const version = text(manifest, "version");
const base = `https://github.com/${repository}`;
const body = JSON.stringify({
  id: text(manifest, "id"),
  ...(dryRun ? { "dry-run": true } : {}),
  release: {
    version,
    // This exact release, not the "latest" URL the manifest itself carries.
    manifest: `${base}/releases/download/${tag}/module.json`,
    notes: `${base}/releases/tag/${tag}`,
    compatibility: {
      minimum: text(compatibility, "minimum"),
      verified: text(compatibility, "verified"),
      maximum: "maximum" in compatibility && typeof compatibility.maximum === "string" ? compatibility.maximum : "",
    },
  },
});

const send = (): Promise<Response> =>
  fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json", Authorization: token }, body });

let response = await send();
if (response.status === 429) {
  // Foundry allows one release per package a minute, and says how long to wait.
  const seconds = Number(response.headers.get("Retry-After") ?? 60);
  console.log(`Foundry asked to wait ${String(seconds)} s.`);
  await sleep((Number.isFinite(seconds) ? seconds : 60) * 1000);
  response = await send();
}

const answer = await response.text();
if (response.ok) {
  console.log(dryRun ? `Foundry accepted ${version} (dry run, nothing saved).` : `Foundry's package list now has ${version}.`);
} else if (response.status === 400 && answer.includes("unique_together")) {
  console.log(`Foundry's package list already has ${version}.`);
} else {
  fail(`Foundry answered ${String(response.status)}: ${answer}`);
}
