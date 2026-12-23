import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig } from "foundry-live-test";

const env = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(env)) process.loadEnvFile(env);

/** The module that translates Foundry itself, needed for any language but English. */
const translation = process.env["LIVE_CORE_TRANSLATION"];
const language = process.env["LIVE_LANG"] ?? "en";
if (language !== "en" && !translation) {
  throw new Error(`LIVE_LANG=${language} needs LIVE_CORE_TRANSLATION, or Foundry's own words stay in English`);
}

export default defineConfig({
  foundry: ["14"],
  packages: [{ path: "../.." }, ...(translation ? [{ path: translation }] : [])],
  language,
  testDir: ".",
});
