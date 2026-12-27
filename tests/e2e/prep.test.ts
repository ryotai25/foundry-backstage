import {
  checkboxIn,
  createUsers,
  expect,
  expectRefused,
  expectState,
  invitationRow,
  openInvitationLinks,
  playersRow,
  readStateFile,
  ROLE,
  servedState,
  setRole,
  startPrep,
  test,
  userStates,
} from "./backstage.ts";

test("prep locks players out, and opening lets them back in", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await createUsers(gm, [
    { name: "Player", role: ROLE.PLAYER },
    { name: "Trusted", role: ROLE.TRUSTED },
    { name: "Changed", role: ROLE.TRUSTED },
    { name: "Assistant", role: ROLE.ASSISTANT },
    // As if this user had written a role onto their own record before being banned.
    { name: "Banned", role: ROLE.NONE, flags: { backstage: { savedRole: ROLE.TRUSTED } } },
  ]);
  await openInvitationLinks(gm);
  const player = await foundry.join("Player");
  // A player may edit flags on their own user. The forged value must not survive prep.
  await player.evaluate(async (role) => {
    await game.user?.setFlag("backstage", "savedRole", role);
  }, ROLE.GAMEMASTER);

  await test.step("start prep", async () => {
    await startPrep(gm);
    expect(await userStates(gm)).toEqual({
      Gamemaster: { role: ROLE.GAMEMASTER, saved: null },
      Player: { role: ROLE.NONE, saved: ROLE.PLAYER },
      Trusted: { role: ROLE.NONE, saved: ROLE.TRUSTED },
      Changed: { role: ROLE.NONE, saved: ROLE.TRUSTED },
      Assistant: { role: ROLE.ASSISTANT, saved: null },
      Banned: { role: ROLE.NONE, saved: null },
    });
  });

  await test.step("the state file says prep, in the documented shape", async () => {
    await expect.poll(() => servedState(foundry)).toBe("prep");
    const file = await readStateFile(foundry);
    expect(file).toEqual({
      schema: 1,
      module: "backstage",
      world: foundry.worldId,
      state: "prep",
      changedAt: expect.any(String) as unknown,
    });
    const changedAt = String(file["changedAt"]);
    expect(new Date(changedAt).toISOString()).toBe(changedAt);
  });

  await test.step("the connected player is sent out, and the server refuses to let them in", async () => {
    await expect(player).toHaveURL(/\/join$/);
    await expectRefused(foundry, "Player", player);
  });

  await test.step("the controls show prep", async () => {
    await expect(checkboxIn(invitationRow(gm))).toHaveCount(1);
    await expect(checkboxIn(invitationRow(gm))).toBeChecked();
    // Collapsed, the Players list shows the state's name without the checkbox.
    await expect(playersRow(gm)).toBeVisible();
    await expect(checkboxIn(playersRow(gm))).toBeHidden();
  });

  await test.step("users change during prep", async () => {
    await createUsers(gm, [{ name: "Late", role: ROLE.PLAYER }]);
    await setRole(gm, "Changed", ROLE.ASSISTANT);
    // The list has been drawn again once it has the new user.
    await expect(gm.locator("#players .player", { hasText: "Late" })).toBeAttached();
    await expect(playersRow(gm)).toBeVisible();
    await expect(checkboxIn(invitationRow(gm))).toBeChecked();
    expect((await userStates(gm))["Trusted"]).toEqual({ role: ROLE.NONE, saved: ROLE.TRUSTED });
  });

  await test.step("open", async () => {
    await checkboxIn(invitationRow(gm)).click();
    await expectState(gm, "open");
    await expect.poll(() => userStates(gm)).toEqual({
      Gamemaster: { role: ROLE.GAMEMASTER, saved: null },
      Player: { role: ROLE.PLAYER, saved: null },
      Trusted: { role: ROLE.TRUSTED, saved: null },
      Changed: { role: ROLE.ASSISTANT, saved: null },
      Assistant: { role: ROLE.ASSISTANT, saved: null },
      Banned: { role: ROLE.NONE, saved: null },
      Late: { role: ROLE.PLAYER, saved: null },
    });
    await expect.poll(() => servedState(foundry)).toBe("open");
    await expect(gm.locator('.backstage[data-state="prep"]')).toHaveCount(0);
    await expect(checkboxIn(invitationRow(gm))).toHaveCount(1);
    await expect(checkboxIn(invitationRow(gm))).not.toBeChecked();
  });

  // Foundry issue #13161: a user who was kicked could not rejoin for minutes.
  await test.step("the player can join again at once", async () => {
    await foundry.join({ name: "Player", page: player });
  });

  await test.step("prep can start again without a reload", async () => {
    await startPrep(gm);
    await expect(player).toHaveURL(/\/join$/);
  });
});
