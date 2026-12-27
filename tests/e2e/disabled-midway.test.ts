import {
  checkboxIn,
  createUsers,
  expect,
  expectState,
  invitationRow,
  openInvitationLinks,
  ROLE,
  servedState,
  setEnabled,
  test,
  userStates,
} from "./backstage.ts";

/** Disabling the module while prep is starting must not leave anyone locked out. The tests share the world. */

test("while the state file is still uploading", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await createUsers(gm, [{ name: "Uploading", role: ROLE.PLAYER }]);
  await openInvitationLinks(gm);
  let finishUpload = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    finishUpload = resolve;
  });
  await gm.route("**/upload", async (route) => {
    await held;
    await route.continue();
  });

  await checkboxIn(invitationRow(gm)).click();
  await gm.locator('dialog.dialog button[data-action="yes"]').click();
  await expectState(gm, "prep");
  await setEnabled(gm, false);

  // Foundry asks the GM to reload at once, so this cannot wait for a slow upload.
  await expectState(gm, "open");
  expect((await userStates(gm))["Uploading"]).toEqual({ role: ROLE.PLAYER, saved: null });

  finishUpload();
  await expect.poll(() => servedState(foundry)).toBe("open");
  await setEnabled(gm, true);
});

test("while the warning is on screen", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await createUsers(gm, [{ name: "Asked", role: ROLE.PLAYER }]);
  await openInvitationLinks(gm);

  await checkboxIn(invitationRow(gm)).click();
  const yes = gm.locator('dialog.dialog button[data-action="yes"]');
  await expect(yes).toBeVisible();
  await setEnabled(gm, false);
  await yes.click();

  await expect(checkboxIn(invitationRow(gm))).toBeEnabled();
  await expectState(gm, "open");
  expect((await userStates(gm))["Asked"]).toEqual({ role: ROLE.PLAYER, saved: null });
  await setEnabled(gm, true);
});

test("by another GM, while the roles are being written", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await createUsers(gm, [{ name: "Written", role: ROLE.PLAYER }]);
  const assistant = await foundry.join({ name: "Assistant", role: "ASSISTANT" });
  await openInvitationLinks(assistant);
  // Hold the assistant's write until the other GM's change has arrived.
  await assistant.evaluate(() => {
    const users = game.users.documentClass;
    const write = users.updateDocuments.bind(users);
    users.updateDocuments = async (...args): Promise<unknown> => {
      users.updateDocuments = write;
      for (;;) {
        const modules = game.settings.get("core", "moduleConfiguration");
        if (typeof modules === "object" && modules !== null && "backstage" in modules && modules.backstage === false) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return write(...args);
    };
  });

  await checkboxIn(invitationRow(assistant)).click();
  await assistant.locator('dialog.dialog button[data-action="yes"]').click();
  await expect.poll(async () => (await userStates(gm))["Written"]).toEqual({ role: ROLE.PLAYER, saved: ROLE.PLAYER });
  await setEnabled(gm, false);

  await expect(checkboxIn(invitationRow(assistant))).toBeEnabled();
  await expect.poll(async () => (await userStates(gm))["Written"]).toEqual({ role: ROLE.PLAYER, saved: null });
  await expectState(gm, "open");
  await setEnabled(gm, true);
});
