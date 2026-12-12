/**
 * Pure logic for Backstage. Nothing in this file touches Foundry, so it can be
 * unit-tested under plain Node.
 */

export const MODULE_ID = "backstage";

/** Key of the per-user flag (`flags.backstage.savedRole`) holding the role to restore. */
export const SAVED_ROLE_FLAG = "savedRole";

/** Mirrors Foundry's `CONST.USER_ROLES`, which has been stable since v9. */
export const USER_ROLES = {
  NONE: 0,
  PLAYER: 1,
  TRUSTED: 2,
  ASSISTANT: 3,
  GAMEMASTER: 4,
} as const;

/**
 * World states. Stored by name rather than as a boolean so that further states
 * (e.g. a mid-session hold) can be added without migrating the setting.
 */
export const STATES = ["open", "prep"] as const;
export type BackstageState = (typeof STATES)[number];
export const DEFAULT_STATE: BackstageState = "open";

export function isBackstageState(value: unknown): value is BackstageState {
  return STATES.some((state) => state === value);
}

/** Read a stored state, falling back to the default for anything unrecognised. */
export function parseState(value: unknown): BackstageState {
  return isBackstageState(value) ? value : DEFAULT_STATE;
}

/** Roles Backstage takes away and gives back: everything below Assistant GM, except NONE. */
export type RestorableRole = typeof USER_ROLES.PLAYER | typeof USER_ROLES.TRUSTED;

export function isRestorableRole(value: unknown): value is RestorableRole {
  return value === USER_ROLES.PLAYER || value === USER_ROLES.TRUSTED;
}

/** The part of a Foundry User that the planning functions look at. */
export interface UserSnapshot {
  readonly id: string;
  readonly role: number;
  /** Raw value of the saved-role flag; `undefined` when absent. Never trusted as-is. */
  readonly savedRole: unknown;
}

export interface PrepPlan {
  /** Users to set to NONE, each with the role to remember for them. */
  readonly lock: readonly { readonly id: string; readonly savedRole: RestorableRole }[];
}

/**
 * Decide who to lock out when entering prep.
 *
 * - Assistant GMs and Gamemasters are never touched.
 * - Users who are already NONE are never touched. That covers both users the GM
 *   banned by hand and users locked by an earlier prep, so running prep twice
 *   cannot replace a remembered role with NONE.
 * - Everyone else is locked and their *current* role is remembered. A flag left
 *   on a user who can currently log in is stale by definition (prep writes the
 *   flag and the NONE role in one update), so it is overwritten rather than kept.
 */
export function planPrep(users: Iterable<UserSnapshot>): PrepPlan {
  const lock: { id: string; savedRole: RestorableRole }[] = [];
  for (const user of users) {
    if (!isRestorableRole(user.role)) continue;
    lock.push({ id: user.id, savedRole: user.role });
  }
  return { lock };
}

export interface OpenPlan {
  /** Users to give their remembered role back to. */
  readonly restore: readonly { readonly id: string; readonly role: RestorableRole }[];
  /** Users whose flag should be removed once the roles are back. */
  readonly clearFlag: readonly string[];
  /** Users whose flag held something that is not a restorable role; reported, not restored. */
  readonly invalid: readonly string[];
}

/**
 * Decide whose role to give back when opening.
 *
 * - Users without a flag are skipped (created during prep, or never locked).
 * - Users who are no longer NONE were changed by a GM during prep; their role is
 *   left alone and only the flag is removed.
 * - A flag that is not PLAYER or TRUSTED is never applied. User flags are
 *   writable by the user themselves, so the flag must not be able to grant a
 *   role Backstage would never have taken away.
 */
export function planOpen(users: Iterable<UserSnapshot>): OpenPlan {
  const restore: { id: string; role: RestorableRole }[] = [];
  const clearFlag: string[] = [];
  const invalid: string[] = [];
  for (const user of users) {
    if (user.savedRole === undefined || user.savedRole === null) continue;
    clearFlag.push(user.id);
    if (user.role !== USER_ROLES.NONE) continue;
    if (isRestorableRole(user.savedRole)) restore.push({ id: user.id, role: user.savedRole });
    else invalid.push(user.id);
  }
  return { restore, clearFlag, invalid };
}

/** File name of the state export inside the world folder. */
export const STATE_FILE_NAME = "backstage.json";

/** Contents of the state export, for tools that read the data folder while the world is down. */
export interface StateFile {
  readonly schema: 1;
  readonly module: typeof MODULE_ID;
  readonly world: string;
  readonly state: BackstageState;
  /** ISO 8601 UTC time of the switch. */
  readonly changedAt: string;
}

export function buildStateFile(world: string, state: BackstageState, now: Date): StateFile {
  return { schema: 1, module: MODULE_ID, world, state, changedAt: now.toISOString() };
}
