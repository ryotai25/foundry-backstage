import {
  MODULE_ID,
  STATE_FILE_NAME,
  USER_ROLES,
  DEFAULT_STATE,
  buildStateFile,
  parseSavedRoles,
  parseState,
  planOpen,
  planPrep,
  type BackstageState,
  type SavedRoles,
  type UserSnapshot,
} from "./core.ts";

const SETTING_STATE = "state";
/** The roles taken away, by user id. See `SavedRoles`. */
const SETTING_SAVED = "savedRoles";

/**
 * The module's whole vocabulary: the name of the state, one sentence saying
 * what it does, and the warning shown before switching to it. Everything else
 * on screen is a checkbox, an icon, or Foundry's own wording.
 */
const TEXT_NAME = "BACKSTAGE.Prep";
const TEXT_HINT = "BACKSTAGE.PrepHint";
const TEXT_WARNING = "BACKSTAGE.PrepWarning";

/**
 * Foundry's own words, offered to the two sentences as placeholders, so that a
 * translation can follow whatever core translation the table has installed
 * instead of fixing its own word for "Player" or "World". A translation uses
 * the ones that fit its grammar and writes the rest out.
 */
const CORE_WORDS = {
  question: "COMMON.AreYouSure",
  player: "USER.RolePlayer",
  world: "PACKAGE.Type.world",
} as const;

/** One of the module's sentences, with Foundry's words filled in. Plain text. */
function sentence(key: string): string {
  const words: Record<string, string> = {};
  for (const [name, coreKey] of Object.entries(CORE_WORDS)) words[name] = game.i18n.localize(coreKey);
  return game.i18n.format(key, words);
}

/** True while a switch is running on this client, so a second click cannot overlap it. */
let busy = false;

function currentState(): BackstageState {
  return parseState(game.settings.get(MODULE_ID, SETTING_STATE));
}

function savedRoles(): SavedRoles {
  return parseSavedRoles(game.settings.get(MODULE_ID, SETTING_SAVED));
}

function snapshots(): UserSnapshot[] {
  return game.users.contents.map((user) => ({ id: user.id, role: user.role }));
}

/**
 * Switching writes user roles and world settings. Assistant GMs may do both by
 * default, but a table can take the settings permission away from them; then
 * the roles would change and the state could not be recorded. Such a user gets
 * no control at all.
 */
function maySwitch(): boolean {
  return game.user?.isGM === true && game.user.can("SETTINGS_MODIFY");
}

/* -------------------------------------------- */
/*  Switching                                   */
/* -------------------------------------------- */

/**
 * Lock out everyone below Assistant GM. The roles to give back are recorded
 * first, so that they are never lost; then the roles are written in one batch.
 * Foundry itself sends a connected user back to the join screen when their own
 * role changes, so there is nothing to do here for people who are logged in.
 */
async function lock(): Promise<void> {
  const before = savedRoles();
  const plan = planPrep(snapshots(), before);
  await game.settings.set(MODULE_ID, SETTING_SAVED, plan.saved);
  if (plan.lock.length === 0) return;
  try {
    await game.users.documentClass.updateDocuments(plan.lock.map((id) => ({ _id: id, role: USER_ROLES.NONE })));
  } catch (error) {
    // Nobody was locked, so the record must not claim otherwise.
    await game.settings.set(MODULE_ID, SETTING_SAVED, before).catch((undo: unknown) => {
      console.warn(`${MODULE_ID} | Could not take back the record of saved roles:`, undo);
    });
    throw error;
  }
}

/** Give the remembered roles back, then forget them. */
async function unlock(): Promise<void> {
  const plan = planOpen(snapshots(), savedRoles());
  if (plan.restore.length > 0) {
    await game.users.documentClass.updateDocuments(plan.restore.map((entry) => ({ _id: entry.id, role: entry.role })));
  }
  await game.settings.set(MODULE_ID, SETTING_SAVED, {});
}

/**
 * Write the state into the world folder, for tools that read the data
 * directory while the world is not running. Never fails the switch.
 */
async function exportStateFile(state: BackstageState): Promise<void> {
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

/** The warning ends with Foundry's own "Are You Sure?", placed by the translation as `{question}`. */
async function confirmPrep(): Promise<boolean> {
  const paragraph = document.createElement("p");
  paragraph.textContent = sentence(TEXT_WARNING);
  const answer = await foundry.applications.api.DialogV2.confirm({
    window: { title: game.i18n.localize(TEXT_NAME) },
    content: paragraph.outerHTML,
    rejectClose: false,
  });
  return answer === true;
}

async function switchTo(target: BackstageState): Promise<void> {
  if (busy || !maySwitch() || target === currentState()) {
    // Put back a checkbox that was clicked to no effect, or remove it if the permission is gone.
    refresh();
    return;
  }
  busy = true;
  refresh();
  try {
    if (target === "prep") {
      if (!(await confirmPrep())) return;
      await lock();
    } else {
      await unlock();
    }
    await game.settings.set(MODULE_ID, SETTING_STATE, target);
    await exportStateFile(target);
  } catch (error) {
    console.error(`${MODULE_ID} | Switching to "${target}" failed:`, error);
    // Shown as text: notifications escape their message.
    ui.notifications.error(`Backstage: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    busy = false;
    // Also puts a checkbox back if the switch was declined or failed.
    refresh();
  }
}

/* -------------------------------------------- */
/*  User interface                              */
/* -------------------------------------------- */

/**
 * Where Backstage shows itself, only to those who may switch. It adds no window or menu entry of
 * its own:
 * - `invitations`: the Invitation Links window, where a GM already looks to let
 *   people in. One more row in the form: a checkbox named after the state.
 * - `players`: the Players list. Collapsed, as it is during play, it shows
 *   nothing while open and the state's name during prep. Expanded, it shows the
 *   same checkbox, so the state can be changed without opening that window.
 */
type HostKind = "invitations" | "players";

const CLASS_ROOT = "backstage";

/** Elements Backstage has drawn into, so a state change can redraw them without the apps re-rendering. */
const hosts = new Map<HTMLElement, HostKind>();

function icon(name: string): HTMLElement {
  const glyph = document.createElement("i");
  glyph.className = `fa-solid ${name} noflex`;
  glyph.inert = true;
  return glyph;
}

function checkbox(state: BackstageState): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = state === "prep";
  input.disabled = busy;
  input.addEventListener("change", () => void switchTo(input.checked ? "prep" : "open"));
  return input;
}

/** A row shaped like the window's own "Local Network" and "Internet" rows, with a hint as core forms have. */
function invitationRow(state: BackstageState): HTMLElement {
  const row = document.createElement("div");
  row.className = `form-group ${CLASS_ROOT}`;

  const input = checkbox(state);
  input.id = "backstage-prep";
  const label = document.createElement("label");
  label.htmlFor = input.id;
  label.append(icon(state === "prep" ? "fa-lock" : "fa-lock-open"), ` ${game.i18n.localize(TEXT_NAME)}`);

  const fields = document.createElement("div");
  fields.className = "form-fields";
  fields.append(input);

  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = sentence(TEXT_HINT);

  row.append(label, fields, hint);
  return row;
}

/**
 * One label holding the checkbox and the state's name. The stylesheet decides
 * from the list's own `expanded` class what of it shows, so expanding needs no
 * redraw.
 */
function playersControl(state: BackstageState): HTMLElement {
  const label = document.createElement("label");
  // Core's own layout classes, as the list's rows use.
  label.className = `${CLASS_ROOT} flexrow`;
  // `data-tooltip-text` is shown as plain text by Foundry, never parsed as HTML.
  label.dataset["tooltipText"] = sentence(TEXT_HINT);
  if (state === "prep") label.append(icon("fa-lock"));
  // `flexrow` lets the name take the row's width, which puts the checkbox at the right edge.
  const name = document.createElement("span");
  name.textContent = game.i18n.localize(TEXT_NAME);
  const input = checkbox(state);
  input.className = "noflex";
  label.append(name, input);
  return label;
}

/** Build what one host shows. DOM calls only: no string reaches the page as HTML. */
function build(kind: HostKind, state: BackstageState): HTMLElement {
  const content = kind === "invitations" ? invitationRow(state) : playersControl(state);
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
  if (!maySwitch()) return;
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
  game.settings.register<SavedRoles>(MODULE_ID, SETTING_SAVED, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
  });
});

Hooks.on("renderInvitationLinks", (_app, element) => {
  attach("invitations", element);
});
Hooks.on("renderPlayers", (_app, element) => {
  attach("players", element);
});
