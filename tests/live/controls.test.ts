import {
  checkboxIn,
  collapsePlayers,
  expandPlayers,
  expect,
  expectState,
  invitationRow,
  openInvitationLinks,
  playersRow,
  test,
  UNFILLED,
} from "./backstage.ts";

test("a GM finds an unchecked checkbox in Invitation Links and in the expanded Players list", async ({ foundry }) => {
  const gm = await foundry.join("Gamemaster");
  await expectState(gm, "open");

  await test.step("Invitation Links", async () => {
    await openInvitationLinks(gm);
    await expect(checkboxIn(invitationRow(gm))).toHaveCount(1);
    await expect(checkboxIn(invitationRow(gm))).toBeVisible();
    await expect(checkboxIn(invitationRow(gm))).not.toBeChecked();
    const hint = invitationRow(gm).locator(".hint");
    await expect(hint).toHaveText(/\S/);
    await expect(hint).not.toHaveText(UNFILLED);
  });

  await test.step("the Settings sidebar is left alone", async () => {
    await expect(gm.locator("#settings")).toBeVisible();
    await expect(gm.locator("#sidebar .backstage, #settings .backstage")).toHaveCount(0);
  });

  await test.step("the Players list shows nothing until it is expanded", async () => {
    await expect(playersRow(gm)).toBeAttached();
    await expect(playersRow(gm)).toBeHidden();
    await expect(checkboxIn(playersRow(gm))).toBeHidden();
    await expandPlayers(gm);
    await expect(playersRow(gm)).toBeVisible();
    await expect(checkboxIn(playersRow(gm))).toBeVisible();
    await expect(checkboxIn(playersRow(gm))).not.toBeChecked();
    await collapsePlayers(gm);
    await expect(playersRow(gm)).toBeHidden();
  });
});

test("a player can join an open world and sees no controls", async ({ foundry }) => {
  const player = await foundry.join({ name: "Player", role: "PLAYER" });
  await player.locator('[data-action="tab"][data-tab="settings"]').click();
  await expect(player.locator("#settings")).toBeVisible();
  await expandPlayers(player);
  await expect(player.locator(".backstage")).toHaveCount(0);
});
