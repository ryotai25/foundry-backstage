import {
  checkboxIn,
  createUsers,
  expandPlayers,
  expect,
  expectState,
  invitationRow,
  openInvitationLinks,
  playersRow,
  ROLE,
  servedState,
  startPrep,
  test,
  userStates,
} from "./backstage.ts";

test("an assistant GM can start and end prep", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await createUsers(gm, [
    { name: "Player", role: ROLE.PLAYER },
    { name: "Trusted", role: ROLE.TRUSTED },
  ]);
  await openInvitationLinks(gm);
  const assistant = await foundry.join({ name: "Assistant", role: "ASSISTANT" });
  await openInvitationLinks(assistant);
  await expect(checkboxIn(invitationRow(assistant))).toBeVisible();

  await test.step("start from Invitation Links", async () => {
    await startPrep(assistant);
    expect(await userStates(gm)).toMatchObject({ Player: { role: ROLE.NONE }, Trusted: { role: ROLE.NONE } });
    await expect.poll(() => servedState(foundry)).toBe("prep");
  });

  await test.step("the other GM's screen follows", async () => {
    await expect(checkboxIn(invitationRow(gm))).toBeChecked();
    await expectState(gm, "prep");
  });

  await test.step("end from the expanded Players list", async () => {
    await expandPlayers(assistant);
    await expect(checkboxIn(playersRow(assistant))).toBeChecked();
    await checkboxIn(playersRow(assistant)).click();
    await expectState(assistant, "open");
    await expect(checkboxIn(invitationRow(gm))).not.toBeChecked();
    await expect.poll(() => userStates(gm)).toMatchObject({
      Player: { role: ROLE.PLAYER, saved: null },
      Trusted: { role: ROLE.TRUSTED, saved: null },
      Assistant: { role: ROLE.ASSISTANT, saved: null },
    });
  });
});

/** Switching writes world settings. Without that permission the roles would change and the state could not be recorded. */
test("an assistant GM who may not modify settings gets no checkbox", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await createUsers(gm, [{ name: "Bystander", role: ROLE.PLAYER }]);
  await openInvitationLinks(gm);
  const before = await gm.evaluate(async (role) => {
    const { permissions } = game;
    await game.settings.set("core", "permissions", { ...permissions, SETTINGS_MODIFY: [role] });
    return permissions;
  }, ROLE.GAMEMASTER);

  const assistant = await foundry.join({ name: "Restricted", role: "ASSISTANT" });
  await openInvitationLinks(assistant);
  await expandPlayers(assistant);
  await expect(assistant.locator(".backstage")).toHaveCount(0);

  await expect(checkboxIn(invitationRow(gm))).toBeVisible();
  await expect(checkboxIn(invitationRow(gm))).not.toBeChecked();
  await expectState(gm, "open");
  expect((await userStates(gm))["Bystander"]).toEqual({ role: ROLE.PLAYER, saved: null });

  // The tests in this file share the world.
  await gm.evaluate((permissions) => game.settings.set("core", "permissions", permissions), before);
});
