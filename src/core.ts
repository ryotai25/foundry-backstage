/** Pure logic: nothing here touches Foundry, so it runs under plain Node. */

export const MODULE_ID = "backstage";

/** Mirrors Foundry's `CONST.USER_ROLES`. */
export const USER_ROLES = {
  NONE: 0,
  PLAYER: 1,
  TRUSTED: 2,
  ASSISTANT: 3,
  GAMEMASTER: 4,
} as const;

/** Stored by name, not as a boolean, so states can be added later. */
export const STATES = ["open", "prep"] as const;
export type BackstageState = (typeof STATES)[number];
export const DEFAULT_STATE: BackstageState = "open";

export function isBackstageState(value: unknown): value is BackstageState {
  return STATES.some((state) => state === value);
}

export function parseState(value: unknown): BackstageState {
  return isBackstageState(value) ? value : DEFAULT_STATE;
}

/** The roles Backstage takes away and gives back. */
export type RestorableRole = typeof USER_ROLES.PLAYER | typeof USER_ROLES.TRUSTED;

export function isRestorableRole(value: unknown): value is RestorableRole {
  return value === USER_ROLES.PLAYER || value === USER_ROLES.TRUSTED;
}

/**
 * Roles taken away, by user id. Kept in a world setting and not in user flags:
 * users can edit their own flags, so a role remembered there could be forged.
 */
export type SavedRoles = Readonly<Record<string, RestorableRole>>;

export function parseSavedRoles(value: unknown): SavedRoles {
  const saved: Record<string, RestorableRole> = {};
  if (typeof value !== "object" || value === null) return saved;
  for (const [id, role] of Object.entries(value)) {
    if (isRestorableRole(role)) saved[id] = role;
  }
  return saved;
}

export interface UserSnapshot {
  readonly id: string;
  readonly role: number;
}

export interface PrepPlan {
  /** User ids to set to NONE. */
  readonly lock: readonly string[];
  /** To store before the roles change. */
  readonly saved: SavedRoles;
}

/**
 * Players and Trusted Players are locked and their role remembered. Users who
 * are already NONE are left alone; an earlier record for one is kept, so a prep
 * that failed halfway can be retried.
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
  readonly restore: readonly { readonly id: string; readonly role: RestorableRole }[];
}

/** Only users on record who are still NONE get their role back. */
export function planOpen(users: Iterable<UserSnapshot>, recorded: SavedRoles): OpenPlan {
  const restore: { id: string; role: RestorableRole }[] = [];
  for (const user of users) {
    const role = recorded[user.id];
    if (role !== undefined && user.role === USER_ROLES.NONE) restore.push({ id: user.id, role });
  }
  return { restore };
}

/** Written into the world folder. */
export const STATE_FILE_NAME = "backstage.json";

/** For tools that read the data folder while the world is down. */
export interface StateFile {
  readonly schema: 1;
  readonly module: typeof MODULE_ID;
  readonly world: string;
  readonly state: BackstageState;
  /** ISO 8601 UTC time of the switch. */
  readonly changedAt: string;
}

/**
 * Whether the file's state is behind the world's. A missing file is fine while
 * the world is open: there is none until the first switch.
 */
export function stateFileIsStale(fileState: unknown, state: BackstageState): boolean {
  if (fileState === undefined) return state !== DEFAULT_STATE;
  return fileState !== state;
}

export function buildStateFile(world: string, state: BackstageState, now: Date): StateFile {
  return { schema: 1, module: MODULE_ID, world, state, changedAt: now.toISOString() };
}
