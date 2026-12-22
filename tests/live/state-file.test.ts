import { buildStateFile } from "../../src/core.ts";
import { expect, expectState, readStateFile, reload, test, writeStateFile } from "./backstage.ts";

test("a state file left behind by a failed upload is written again when a GM opens the world", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await expectState(gm, "open");
  await writeStateFile(foundry, buildStateFile(foundry.worldId, "prep", new Date()));
  await reload(gm);
  await expect.poll(async () => (await readStateFile(foundry))["state"]).toBe("open");
});
