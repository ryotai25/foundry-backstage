import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@ryotai25/foundryvtt-e2e";

const env = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(env)) process.loadEnvFile(env);

/** The module that translates Foundry itself, needed for any language but English. */
const translation = process.env["E2E_CORE_TRANSLATION"];
const language = process.env["E2E_LANG"] ?? "en";
if (language !== "en" && !translation) {
  throw new Error(`E2E_LANG=${language} needs E2E_CORE_TRANSLATION, or Foundry's own words stay in English`);
}

export default defineConfig({
  foundry: ["14"],
  packages: [{ path: "../.." }, ...(translation ? [{ path: translation }] : [])],
  language,
  testDir: ".",
});
