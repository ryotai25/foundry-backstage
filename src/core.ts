/**
 * Pure logic for Backstage. Nothing in this file touches Foundry, so it can be
 * unit-tested under plain Node.
 */

export const MODULE_ID = "backstage";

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

/**
 * The roles Backstage has taken away, by user id. Kept in a world setting, which
 * players cannot write, and not on the users themselves: a user may edit the
 * flags on their own record, so a role remembered there could be forged.
 */
export type SavedRoles = Readonly<Record<string, RestorableRole>>;

/** Read the stored record, keeping only entries that are a restorable role. */
export function parseSavedRoles(value: unknown): SavedRoles {
  const saved: Record<string, RestorableRole> = {};
  if (typeof value !== "object" || value === null) return saved;
  for (const [id, role] of Object.entries(value)) {
    if (isRestorableRole(role)) saved[id] = role;
  }
  return saved;
}

/** The part of a Foundry User that the planning functions look at. */
export interface UserSnapshot {
  readonly id: string;
  readonly role: number;
}

export interface PrepPlan {
  /** Ids of the users to set to NONE. */
  readonly lock: readonly string[];
  /** The record to store before the roles are changed. */
  readonly saved: SavedRoles;
}

/**
 * Decide who to lock out when entering prep, and what to remember.
 *
 * - Assistant GMs and Gamemasters are never touched.
 * - Users who are already NONE are never touched, so someone banned by hand
 *   stays as they are.
 * - Everyone else is locked and their current role is remembered.
 * - An entry already on record is kept only for a user who is NONE now. That is
 *   what an earlier prep leaves behind if it changed the roles and then failed
 *   to record the state; keeping it lets a second attempt finish the job.
 */
export function planPrep(users: Iterable<UserSnapshot>, recorded: SavedRoles): PrepPlan {
  const lock: string[] = [];
  const saved: Record<string, RestorableRole> = {};
  for (const user of users) {
    if (isRestorableRole(user.role)) {
      lock.push(user.id);
      saved[user.id] = user.role;
    } else if (user.role === USER_ROLES.NONE) {
      const earlier = recorded[user.id];
      if (earlier !== undefined) saved[user.id] = earlier;
    }
  }
  return { lock, saved };
}

export interface OpenPlan {
  /** Users to give their remembered role back to. */
  readonly restore: readonly { readonly id: string; readonly role: RestorableRole }[];
}

/**
 * Decide whose role to give back when opening.
 *
 * - Users not on record are skipped (banned by hand, created during prep, or
 *   never locked).
 * - Users who are no longer NONE were changed by a GM during prep; their role
 *   is left alone.
 */
export function planOpen(users: Iterable<UserSnapshot>, recorded: SavedRoles): OpenPlan {
  const restore: { id: string; role: RestorableRole }[] = [];
  for (const user of users) {
    const role = recorded[user.id];
    if (role !== undefined && user.role === USER_ROLES.NONE) restore.push({ id: user.id, role });
  }
  return { restore };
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
