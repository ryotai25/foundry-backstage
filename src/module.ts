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
  stateFileIsStale,
  type BackstageState,
  type SavedRoles,
  type UserSnapshot,
} from "./core.ts";

const SETTING_STATE = "state";
const SETTING_SAVED = "savedRoles";

const TEXT_NAME = "BACKSTAGE.Prep";
const TEXT_HINT = "BACKSTAGE.PrepHint";
const TEXT_WARNING = "BACKSTAGE.PrepWarning";
const TEXT_FILE_FAILED = "BACKSTAGE.StateFileFailed";

/** Core's own words, offered to the module's sentences as placeholders. */
const CORE_WORDS = {
  question: "COMMON.AreYouSure",
  player: "USER.RolePlayer",
  world: "PACKAGE.Type.world",
} as const;

function sentence(key: string): string {
  const words: Record<string, string> = {};
  for (const [name, coreKey] of Object.entries(CORE_WORDS)) words[name] = game.i18n.localize(coreKey);
  return game.i18n.format(key, words);
}

/** True while a switch is running on this client. */
let busy = false;

/** True while this client is writing the state file. */
let exporting = false;

function currentState(): BackstageState {
  return parseState(game.settings.get(MODULE_ID, SETTING_STATE));
}

function savedRoles(): SavedRoles {
  return parseSavedRoles(game.settings.get(MODULE_ID, SETTING_SAVED));
}

function snapshots(): UserSnapshot[] {
  return game.users.contents.map((user) => ({ id: user.id, role: user.role }));
}

/** Whether the world has the module enabled. Its code keeps running until the page is reloaded. */
function isEnabled(modules: unknown = game.settings.get("core", "moduleConfiguration")): boolean {
  return typeof modules === "object" && modules !== null && MODULE_ID in modules && modules[MODULE_ID] === true;
}

/** Switching writes roles and world settings; a GM who may not write settings gets no control. */
function maySwitch(): boolean {
  return game.user?.isGM === true && game.user.can("SETTINGS_MODIFY");
}

/* -------------------------------------------- */
/*  Switching                                   */
/* -------------------------------------------- */

/** The record is written before the roles, so it is never lost. Foundry itself logs out connected users. */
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

async function unlock(): Promise<void> {
  const plan = planOpen(snapshots(), savedRoles());
  if (plan.restore.length > 0) {
    await game.users.documentClass.updateDocuments(plan.restore.map((entry) => ({ _id: entry.id, role: entry.role })));
  }
  await game.settings.set(MODULE_ID, SETTING_SAVED, {});
}

/** Follows the state until the two agree: a switch does not wait for the upload, so the next may come first. */
async function exportStateFile(): Promise<void> {
  if (exporting) return;
  exporting = true;
  let state: BackstageState;
  do {
    state = currentState();
    await uploadStateFile(state);
  } while (state !== currentState());
  exporting = false;
}

/** Never throws. */
async function uploadStateFile(state: BackstageState): Promise<void> {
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
    if (!uploaded) throw new Error("the upload was refused");
  } catch (error) {
    console.warn(`${MODULE_ID} | ${STATE_FILE_NAME} was not written:`, error);
    ui.notifications.warn(`Backstage: ${game.i18n.format(TEXT_FILE_FAILED, { file: STATE_FILE_NAME })}`);
  }
}

/** The state the file on the server holds, or undefined if there is no readable file. */
async function readStateFile(): Promise<unknown> {
  try {
    const response = await fetch(`worlds/${game.world.id}/${STATE_FILE_NAME}`, { cache: "no-store" });
    if (!response.ok) return undefined;
    const content: unknown = await response.json();
    return typeof content === "object" && content !== null && "state" in content ? content.state : undefined;
  } catch {
    return undefined;
  }
}

/** A switch whose upload failed leaves the file behind. Write it again when a GM next opens the world. */
async function repairStateFile(): Promise<void> {
  if (!maySwitch() || busy) return;
  if (stateFileIsStale(await readStateFile(), currentState())) await exportStateFile();
}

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
    // Undo the click on screen.
    refresh();
    return;
  }
  busy = true;
  refresh();
  try {
    if (target === "prep") {
      if (!(await confirmPrep()) || !isEnabled()) return;
      await lock();
    } else {
      await unlock();
    }
    await game.settings.set(MODULE_ID, SETTING_STATE, target);
    void exportStateFile();
  } catch (error) {
    console.error(`${MODULE_ID} | Switching to "${target}" failed:`, error);
    ui.notifications.error(`Backstage: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    busy = false;
    refresh();
  }
  // Disabled in the meantime, by this GM or another.
  if (target === "prep" && !isEnabled()) await switchTo("open");
}

/* -------------------------------------------- */
/*  User interface                              */
/* -------------------------------------------- */

/** The Invitation Links window and the Players list. */
type HostKind = "invitations" | "players";

const CLASS_ROOT = "backstage";

/** Elements drawn into, redrawn on a state change. */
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

/** A row shaped like the window's own. */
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

/** The stylesheet hides parts of this while the list is collapsed. */
function playersControl(state: BackstageState): HTMLElement {
  const label = document.createElement("label");
  label.className = `${CLASS_ROOT} flexrow`;
  label.dataset["tooltipText"] = sentence(TEXT_HINT);
  label.append(icon(state === "prep" ? "fa-lock" : "fa-lock-open"));
  // Core's `flexrow` stretches the name, which puts the checkbox at the right edge.
  const name = document.createElement("span");
  name.textContent = game.i18n.localize(TEXT_NAME);
  const input = checkbox(state);
  input.className = "noflex";
  label.append(name, input);
  return label;
}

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

/** Disabling the module would leave players locked out with nothing to let them back in: end prep first. */
Hooks.on("updateSetting", (setting, _changes, _options, userId) => {
  if (setting.key !== "core.moduleConfiguration" || userId !== game.user?.id) return;
  if (!isEnabled(setting.value)) void switchTo("open");
});

Hooks.once("ready", () => void repairStateFile());

Hooks.on("renderInvitationLinks", (_app, element) => {
  attach("invitations", element);
});
Hooks.on("renderPlayers", (_app, element) => {
  attach("players", element);
});
