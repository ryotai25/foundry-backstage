/** Backstage's controls, and what it leaves behind, as the E2E tests see them. */
import { type Locator, type Page } from "@playwright/test";
import { test as base, expect, type Foundry } from "@ryotai25/foundryvtt-e2e";

import { STATE_FILE_NAME, type BackstageState, type StateFile } from "../../src/core.ts";

export { expect };

/** A GM's client looks for the state file at once, and a world has none until its first switch. */
export const test = base.extend({
  foundry: async ({ foundry }, use) => {
    foundry.allowErrors(/status of 404 .*\/backstage\.json$/);
    await use(foundry);
  },
});

export const ROLE = { NONE: 0, PLAYER: 1, TRUSTED: 2, ASSISTANT: 3, GAMEMASTER: 4 } as const;

/** Text with a placeholder or a translation key left in it, such as `{player}` or `USER.RolePlayer`. */
export const UNFILLED = /[{}]|[A-Z]+\.[A-Za-z]/;

export const invitationRow = (page: Page): Locator => page.locator('#invitation-links .backstage[data-host="invitations"]');
export const playersRow = (page: Page): Locator => page.locator('#players .backstage[data-host="players"]');
export const checkboxIn = (row: Locator): Locator => row.getByRole("checkbox");

/** Resolves after Backstage has had its turn at the window, so that what is missing then stays missing. */
export async function openInvitationLinks(page: Page): Promise<void> {
  await page.locator('[data-action="tab"][data-tab="settings"]').click();
  const rendered = page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        Hooks.once("renderInvitationLinks", resolve);
      }),
  );
  await page.locator('#settings [data-app="invitations"]').click();
  await rendered;
  await expect(page.locator("#invitation-links")).toBeVisible();
}

export async function expandPlayers(page: Page): Promise<void> {
  await page.locator("#players-expand").click();
  await expect(page.locator("#players")).toContainClass("expanded");
}

export async function collapsePlayers(page: Page): Promise<void> {
  await page.locator("#players-expand").click();
  await expect(page.locator("#players")).not.toContainClass("expanded");
}

/** Tick the checkbox in Invitation Links, read the warning and accept it. */
export async function startPrep(page: Page): Promise<void> {
  await checkboxIn(invitationRow(page)).click();
  const dialog = page.locator("dialog.dialog");
  const warning = dialog.locator(".dialog-content");
  await expect(warning).toHaveText(/\S/);
  await expect(warning).not.toHaveText(UNFILLED);
  await dialog.locator('button[data-action="yes"]').click();
  await expectState(page, "prep");
  // Until the switch is over the checkbox is disabled, and Backstage ignores a further one.
  await expect(checkboxIn(invitationRow(page))).toBeEnabled();
}

export async function expectState(page: Page, state: BackstageState): Promise<void> {
  await expect.poll(() => page.evaluate(() => game.settings.get("backstage", "state"))).toBe(state);
}

/** What Manage Modules saves. The module's code keeps running until the page is reloaded. */
export async function setEnabled(gm: Page, enabled: boolean): Promise<void> {
  await gm.evaluate(async (backstage) => {
    const modules = game.settings.get("core", "moduleConfiguration");
    await game.settings.set("core", "moduleConfiguration", { ...(typeof modules === "object" ? modules : {}), backstage });
  }, enabled);
}

export interface UserState {
  readonly role: number;
  /** The role Backstage has on record for the user, or null. */
  readonly saved: unknown;
}

export function userStates(page: Page): Promise<Record<string, UserState>> {
  return page.evaluate(() => {
    const stored = game.settings.get("backstage", "savedRoles");
    const record: Record<string, unknown> = typeof stored === "object" && stored !== null ? { ...stored } : {};
    return Object.fromEntries(game.users.contents.map((user) => [user.name, { role: user.role, saved: record[user.id] ?? null }]));
  });
}

export async function createUsers(gm: Page, users: readonly Readonly<Record<string, unknown>>[]): Promise<void> {
  await gm.evaluate(async (list) => {
    for (const user of list) await game.users.documentClass.create(user);
  }, users);
}

export async function setRole(gm: Page, name: string, role: number): Promise<void> {
  await gm.evaluate(async (change) => {
    await game.users.getName(change.name)?.update({ role: change.role });
  }, { name, role });
}

/** The server turns the login down, and the user stays on the join screen. Without a page, a new one is opened. */
export async function expectRefused(foundry: Foundry, name: string, from?: Page): Promise<Page> {
  foundry.allowErrors(/status of 401 .*\/join$/);
  const { page, status } = await foundry.tryJoin(from === undefined ? { name } : { name, page: from });
  expect(status).toBe(401);
  // The join screen says so once it has dealt with the answer.
  await expect(page.locator("#notifications .notification.error")).toBeVisible();
  await expect(page).toHaveURL(/\/join$/);
  return page;
}

/** The state in the file as the server hands it out, or the HTTP status if it does not. */
export async function servedState(foundry: Foundry): Promise<unknown> {
  const response = await fetch(`${foundry.url}/worlds/${foundry.worldId}/${STATE_FILE_NAME}`, { cache: "no-store" });
  if (!response.ok) return response.status;
  return (await response.json() as { state?: unknown }).state;
}

const stateFilePath = (foundry: Foundry): string => `Data/worlds/${foundry.worldId}/${STATE_FILE_NAME}`;

/** The state file as it lies on disk, which is how a tool reads it while the world is not running. */
export async function readStateFile(foundry: Foundry): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse((await foundry.readData(stateFilePath(foundry))) ?? "null");
  return typeof parsed === "object" && parsed !== null ? { ...parsed } : {};
}

export async function writeStateFile(foundry: Foundry, content: StateFile): Promise<void> {
  await foundry.writeData(stateFilePath(foundry), JSON.stringify(content));
}
