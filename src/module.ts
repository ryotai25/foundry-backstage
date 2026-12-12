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
 * Where Backstage shows itself, all GM-only. It adds no window or menu entry of
 * its own:
 * - `invitations`: the Invitation Links window, where a GM already looks to let
 *   people in. One more row in the form: the state, and the switch.
 * - `players`: the Players list. Collapsed, as it is during play, it shows
 *   nothing while open and a one-word badge during prep. Expanded, it shows the
 *   switch, so the state can be changed without opening that window.
 */
type HostKind = "invitations" | "players";

const CLASS_ROOT = "backstage";

/** Elements Backstage has drawn into, so a state change can redraw them without the apps re-rendering. */
const hosts = new Map<HTMLElement, HostKind>();

function icon(name: string): HTMLElement {
  const glyph = document.createElement("i");
  glyph.className = `fa-solid ${name}`;
  glyph.inert = true;
  return glyph;
}

function button(label: string, iconName: string, target: BackstageState): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.disabled = busy;
  element.append(icon(iconName), ` ${label}`);
  element.addEventListener("click", () => void switchTo(target));
  return element;
}

/** A row shaped like the window's own "Local Network" and "Internet" rows. */
function invitationRow(state: BackstageState): HTMLElement {
  const row = document.createElement("div");
  row.className = `form-group ${CLASS_ROOT}`;

  // The label is the state itself: "Players: prep" needs no separate field.
  const label = document.createElement("label");
  label.className = "backstage-state";
  label.append(icon(state === "prep" ? "fa-lock" : "fa-lock-open"), ` ${t(`State.${state}`)}`);

  const fields = document.createElement("div");
  fields.className = "form-fields";
  if (state === "prep") {
    const unlocked = planPrep(snapshots()).lock.length;
    if (unlocked > 0) {
      const more = button(tf("Button.LockMore", { count: unlocked }), "fa-user-lock", "prep");
      // `data-tooltip-text` is shown as plain text by Foundry, never parsed as HTML.
      more.dataset["tooltipText"] = tf("Button.LockMoreHint", { count: unlocked });
      fields.append(more);
    }
    fields.append(button(t("Button.Open"), "fa-lock-open", "open"));
  } else {
    fields.append(button(t("Button.Prep"), "fa-lock", "prep"));
  }
  row.append(label, fields);
  return row;
}

/**
 * Collapsed, the list shows a one-word badge during prep and nothing otherwise.
 * Expanded, it shows the switch. Which of the two is visible is decided by the
 * stylesheet from the list's own `expanded` class, so expanding needs no redraw.
 */
function playersControls(state: BackstageState): HTMLElement {
  const root = document.createElement("div");
  root.className = CLASS_ROOT;
  if (state === "prep") {
    const badge = document.createElement("p");
    badge.className = "backstage-badge";
    badge.append(icon("fa-lock"), ` ${t("Status.PrepShort")}`);
    // `data-tooltip-text` is shown as plain text by Foundry, never parsed as HTML.
    badge.dataset["tooltipText"] = t("Status.Prep");
    root.append(badge);
  }
  const toggle =
    state === "prep" ? button(t("Button.Open"), "fa-lock-open", "open") : button(t("Button.Prep"), "fa-lock", "prep");
  toggle.classList.add("backstage-switch");
  root.append(toggle);
  return root;
}

/** Build what one host shows. DOM calls only: no string reaches the page as HTML. */
function build(kind: HostKind, state: BackstageState): HTMLElement {
  let content: HTMLElement;
  if (kind === "invitations") content = invitationRow(state);
  else content = playersControls(state);
  content.dataset["state"] = state;
  content.dataset["host"] = kind;
  return content;
}

function place(kind: HostKind, host: HTMLElement, content: HTMLElement): void {
  if (kind === "invitations") {
    const rows = host.querySelectorAll(".form-group");
    const last = rows[rows.length - 1];
    if (last) last.after(content);
    else (host.querySelector(".window-content") ?? host).append(content);
  } else {
    const stats = host.querySelector("#performance-stats");
    if (stats) stats.before(content);
    else host.append(content);
  }
}

function draw(kind: HostKind, host: HTMLElement): void {
  for (const old of host.querySelectorAll(`.${CLASS_ROOT}`)) old.remove();
  if (game.user?.isGM !== true) return;
  place(kind, host, build(kind, currentState()));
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

Hooks.on("renderInvitationLinks", (_app, element) => {
  attach("invitations", element);
});
// The Players list re-renders whenever a user's role changes; redrawing here keeps "Lock N more" current.
Hooks.on("renderPlayers", (_app, element) => {
  attach("players", element);
  refresh();
});
