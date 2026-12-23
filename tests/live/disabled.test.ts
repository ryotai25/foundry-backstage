import type { Page } from "@playwright/test";

import {
  createUsers,
  expect,
  expectState,
  openInvitationLinks,
  ROLE,
  servedState,
  startPrep,
  test,
  userStates,
} from "./backstage.ts";

async function setEnabled(gm: Page, enabled: boolean): Promise<void> {
  await gm.evaluate(async (backstage) => {
    const modules = game.settings.get("core", "moduleConfiguration");
    await game.settings.set("core", "moduleConfiguration", { ...(typeof modules === "object" ? modules : {}), backstage });
  }, enabled);
}

test("disabling the module during prep lets everyone back in", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await createUsers(gm, [
    { name: "Player", role: ROLE.PLAYER },
    { name: "Trusted", role: ROLE.TRUSTED },
  ]);
  await openInvitationLinks(gm);
  const player = await foundry.join("Player");
  await startPrep(gm);
  await expect(player).toHaveURL(/\/join$/);

  await test.step("prep ends by itself", async () => {
    await setEnabled(gm, false);
    await expectState(gm, "open");
    await expect.poll(() => servedState(foundry)).toBe("open");
    expect(await userStates(gm)).toMatchObject({
      Player: { role: ROLE.PLAYER, saved: null },
      Trusted: { role: ROLE.TRUSTED, saved: null },
    });
  });

  await test.step("the controls are gone after a reload", async () => {
    await foundry.reload(gm);
    expect(await gm.evaluate(() => game.modules.get("backstage")?.active)).not.toBe(true);
    await openInvitationLinks(gm);
    await expect(gm.locator(".backstage")).toHaveCount(0);
  });

  await test.step("the player can join", async () => {
    await foundry.join({ name: "Player", page: player });
  });

  await test.step("enabled again, the module can start prep again", async () => {
    await setEnabled(gm, true);
    await foundry.reload(gm);
    await openInvitationLinks(gm);
    await startPrep(gm);
    await expect(player).toHaveURL(/\/join$/);
    await expect.poll(() => servedState(foundry)).toBe("prep");
    await expect.poll(() => userStates(gm)).toMatchObject({
      Player: { role: ROLE.NONE, saved: ROLE.PLAYER },
      Trusted: { role: ROLE.NONE, saved: ROLE.TRUSTED },
    });
  });
});
