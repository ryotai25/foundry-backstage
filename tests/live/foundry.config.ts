import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig } from "foundry-live-test";

const env = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(env)) process.loadEnvFile(env);

/** The module that translates Foundry itself, needed for any language but English. */
const translation = process.env["LIVE_CORE_TRANSLATION"];

export default defineConfig({
  foundry: ["14"],
  packages: [{ path: "../.." }, ...(translation === undefined ? [] : [{ path: translation }])],
  language: process.env["LIVE_LANG"] ?? "en",
  testDir: ".",
});
