import {
  checkboxIn,
  createUsers,
  expect,
  expectRefused,
  expectState,
  invitationRow,
  openInvitationLinks,
  readStateFile,
  ROLE,
  servedState,
  startPrep,
  test,
  userStates,
} from "./backstage.ts";

/** What a hosted table does every day: the server stops during prep and comes back later. */
test("prep outlasts a server restart", async ({ foundry }) => {
  const before = await foundry.join("Gamemaster");
  await createUsers(before, [
    { name: "Player", role: ROLE.PLAYER },
    { name: "Trusted", role: ROLE.TRUSTED },
  ]);
  await openInvitationLinks(before);
  await startPrep(before);
  await expect.poll(() => servedState(foundry)).toBe("prep");

  await foundry.restart(async () => {
    expect((await readStateFile(foundry))["state"]).toBe("prep");
  });

  const player = await test.step("the player is still refused", () => expectRefused(foundry, "Player"));

  const gm = await foundry.join("Gamemaster");
  await test.step("the state and the record survived", async () => {
    await openInvitationLinks(gm);
    await expect(checkboxIn(invitationRow(gm))).toBeChecked();
    await expectState(gm, "prep");
    expect((await userStates(gm))["Player"]).toEqual({ role: ROLE.NONE, saved: ROLE.PLAYER });
  });

  await test.step("ending prep restores everyone", async () => {
    await checkboxIn(invitationRow(gm)).click();
    await expectState(gm, "open");
    await expect.poll(() => userStates(gm)).toMatchObject({
      Player: { role: ROLE.PLAYER, saved: null },
      Trusted: { role: ROLE.TRUSTED, saved: null },
    });
    await expect.poll(async () => (await readStateFile(foundry))["state"]).toBe("open");
    await foundry.join({ name: "Player", page: player });
  });
});
