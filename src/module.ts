import {
  MODULE_ID,
  SAVED_ROLE_FLAG,
  STATE_FILE_NAME,
  USER_ROLES,
  DEFAULT_STATE,
  buildStateFile,
  parseState,
  planOpen,
  planPrep,
  type BackstageState,
  type UserSnapshot,
} from "./core.ts";

const SETTING_STATE = "state";
const SETTING_EXPORT = "exportStateFile";

/** True while a switch is running on this client, so a second click cannot overlap it. */
let busy = false;

function t(key: string): string {
  return game.i18n.localize(`BACKSTAGE.${key}`);
}

function tf(key: string, data: Readonly<Record<string, string | number>>): string {
  return game.i18n.format(`BACKSTAGE.${key}`, data);
}

function currentState(): BackstageState {
  return parseState(game.settings.get(MODULE_ID, SETTING_STATE));
}

function snapshots(): UserSnapshot[] {
  return game.users.contents.map((user) => ({
    id: user.id,
    role: user.role,
    savedRole: user.getFlag(MODULE_ID, SAVED_ROLE_FLAG),
  }));
}

/* -------------------------------------------- */
/*  Switching                                   */
/* -------------------------------------------- */

/**
 * Lock out everyone below Assistant GM. The roles are written first, in one
 * batch, and the state is only recorded once the server has accepted them.
 * Foundry itself sends a connected user back to the join screen when their own
 * role changes, so there is nothing to do here for people who are logged in.
 */
async function lock(): Promise<number> {
  const plan = planPrep(snapshots());
  if (plan.lock.length > 0) {
    await game.users.documentClass.updateDocuments(
      plan.lock.map((entry) => ({
        _id: entry.id,
        role: USER_ROLES.NONE,
        flags: { [MODULE_ID]: { [SAVED_ROLE_FLAG]: entry.savedRole } },
      })),
    );
  }
  return plan.lock.length;
}

/** Give the remembered roles back, then drop the flags. */
async function unlock(): Promise<number> {
  const plan = planOpen(snapshots());
  if (plan.restore.length > 0) {
    await game.users.documentClass.updateDocuments(
      plan.restore.map((entry) => ({ _id: entry.id, role: entry.role })),
    );
  }
  if (plan.invalid.length > 0) {
    console.warn(`${MODULE_ID} | Ignored a saved role that is not Player or Trusted for:`, plan.invalid);
    ui.notifications.warn(tf("Notify.InvalidSaved", { count: plan.invalid.length }));
  }
  // A role change replaces the User instance in the collection, so look each one up again.
  // A flag that fails to clear is harmless: it is stale, and the next prep overwrites it.
  const cleared = await Promise.allSettled(
    plan.clearFlag.map(async (id) => {
      await game.users.get(id)?.unsetFlag(MODULE_ID, SAVED_ROLE_FLAG);
    }),
  );
  for (const result of cleared) {
    if (result.status === "rejected") console.warn(`${MODULE_ID} | Could not clear a saved role:`, result.reason);
  }
  return plan.restore.length;
}

/**
 * Write the state into the world folder, for tools that read the data
 * directory while the world is not running. Never fails the switch.
 */
async function exportStateFile(state: BackstageState): Promise<void> {
  if (game.settings.get(MODULE_ID, SETTING_EXPORT) !== true) return;
  if (game.user?.can("FILES_UPLOAD") !== true) {
    console.warn(`${MODULE_ID} | Skipped ${STATE_FILE_NAME}: this user may not upload files.`);
    return;
  }
  try {
    const worldId = game.world.id;
    const json = `${JSON.stringify(buildStateFile(worldId, state, new Date()), null, 2)}\n`;
    const file = new File([json], STATE_FILE_NAME, { type: "application/json" });
    const response = await foundry.applications.apps.FilePicker.implementation.upload(
      "data",
      `worlds/${worldId}`,
      file,
      {},
      { notify: false },
    );
    const uploaded = typeof response === "object" && response !== null && "path" in response;
    if (!uploaded) console.warn(`${MODULE_ID} | ${STATE_FILE_NAME} was not written.`);
  } catch (error) {
    console.warn(`${MODULE_ID} | ${STATE_FILE_NAME} was not written:`, error);
  }
}

async function confirmPrep(count: number): Promise<boolean> {
  const paragraph = document.createElement("p");
  paragraph.textContent = tf("Confirm.Content", { count });
  const answer = await foundry.applications.api.DialogV2.confirm({
    window: { title: t("Confirm.Title") },
    content: paragraph.outerHTML,
    rejectClose: false,
  });
  return answer === true;
}

async function switchTo(target: BackstageState): Promise<void> {
  if (busy || game.user?.isGM !== true) return;
  busy = true;
  refresh();
  try {
    if (target === "prep") {
      const pending = planPrep(snapshots()).lock.length;
      if (!(await confirmPrep(pending))) return;
      const count = await lock();
      await game.settings.set(MODULE_ID, SETTING_STATE, target);
      ui.notifications.info(tf("Notify.Prep", { count }));
    } else {
      const count = await unlock();
      await game.settings.set(MODULE_ID, SETTING_STATE, target);
      ui.notifications.info(tf("Notify.Open", { count }));
    }
    await exportStateFile(target);
  } catch (error) {
    console.error(`${MODULE_ID} | Switching to "${target}" failed:`, error);
    ui.notifications.error(t("Notify.Failed"));
  } finally {
    busy = false;
    refresh();
  }
}

/* -------------------------------------------- */
/*  User interface                              */
/* -------------------------------------------- */

/**
 * Where Backstage shows itself, all GM-only:
 * - `settings`: the Access section of the Settings sidebar, next to Invitation
 *   Links and Log Out. Carries the switch.
 * - `players`: the Players list. Carries the switch too, so the state stays
 *   visible while the sidebar is on another tab. Some GMs hide this list, which
 *   is why it is not the only place.
 * - `invitations`: the Invitation Links window. During prep it carries a notice
 *   only, because the links it shows will not let a player in.
 */
type HostKind = "settings" | "invitations" | "players";

const CLASS_ROOT = "backstage";

/** Elements Backstage has drawn into, so a state change can redraw them without the apps re-rendering. */
const hosts = new Map<HTMLElement, HostKind>();

function button(label: string, icon: string, target: BackstageState): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.disabled = busy;
  const glyph = document.createElement("i");
  glyph.className = `fa-solid ${icon}`;
  glyph.inert = true;
  element.append(glyph, ` ${label}`);
  element.addEventListener("click", () => void switchTo(target));
  return element;
}

function notice(): HTMLElement {
  const element = document.createElement("p");
  element.className = "backstage-notice";
  const glyph = document.createElement("i");
  glyph.className = "fa-solid fa-lock";
  glyph.inert = true;
  element.append(glyph, ` ${t("Status.Prep")}`);
  return element;
}

/** Build what one host shows. DOM calls only: no string reaches the page as HTML. */
function build(kind: HostKind, state: BackstageState): HTMLElement | null {
  const hasSwitch = kind !== "invitations";
  if (!hasSwitch && state !== "prep") return null;
  const root = document.createElement("div");
  root.className = CLASS_ROOT;
  root.dataset["state"] = state;
  root.dataset["host"] = kind;
  if (state === "prep") root.append(notice());
  if (hasSwitch) {
    if (state === "prep") {
      const unlocked = planPrep(snapshots()).lock.length;
      if (unlocked > 0) root.append(button(tf("Button.LockMore", { count: unlocked }), "fa-user-lock", "prep"));
      root.append(button(t("Button.Open"), "fa-lock-open", "open"));
    } else {
      root.append(button(t("Button.Prep"), "fa-lock", "prep"));
    }
  }
  return root;
}

function place(kind: HostKind, host: HTMLElement, content: HTMLElement): void {
  if (kind === "settings") {
    const section = host.querySelector("section.access");
    const invite = section?.querySelector('[data-app="invitations"]');
    if (invite) invite.after(content);
    else (section ?? host).append(content);
  } else if (kind === "invitations") {
    const hint = host.querySelector(".window-content .hint, .hint");
    if (hint) hint.before(content);
    else host.append(content);
  } else {
    const stats = host.querySelector("#performance-stats");
    if (stats) stats.before(content);
    else host.append(content);
  }
}

function draw(kind: HostKind, host: HTMLElement): void {
  for (const old of host.querySelectorAll(`.${CLASS_ROOT}`)) old.remove();
  if (game.user?.isGM !== true) return;
  const content = build(kind, currentState());
  if (content) place(kind, host, content);
}

function refresh(): void {
  for (const [host, kind] of hosts) {
    if (host.isConnected) draw(kind, host);
    else hosts.delete(host);
  }
}

function attach(kind: HostKind, host: HTMLElement): void {
  hosts.set(host, kind);
  draw(kind, host);
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register<BackstageState>(MODULE_ID, SETTING_STATE, {
    scope: "world",
    config: false,
    type: String,
    default: DEFAULT_STATE,
    onChange: refresh,
  });
  game.settings.register<boolean>(MODULE_ID, SETTING_EXPORT, {
    name: "BACKSTAGE.Settings.Export.Name",
    hint: "BACKSTAGE.Settings.Export.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
});

Hooks.on("renderSettings", (_app, element) => {
  attach("settings", element);
});
Hooks.on("renderInvitationLinks", (_app, element) => {
  attach("invitations", element);
});
// The Players list re-renders whenever a user's role changes, which also keeps "Lock N more" current.
Hooks.on("renderPlayers", (_app, element) => {
  attach("players", element);
  refresh();
});
