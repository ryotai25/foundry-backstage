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
const CONTROLS_ID = "backstage-controls";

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
    ui.players?.render();
  }
}

/* -------------------------------------------- */
/*  Controls in the Players list                */
/* -------------------------------------------- */

function button(label: string, icon: string, target: BackstageState): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "backstage-button";
  element.disabled = busy;
  const glyph = document.createElement("i");
  glyph.className = `fa-solid ${icon}`;
  glyph.inert = true;
  const text = document.createElement("span");
  text.textContent = label;
  element.append(glyph, text);
  element.addEventListener("click", () => void switchTo(target));
  return element;
}

/** Build the controls with DOM calls only: no string reaches the page as HTML. */
function buildControls(): HTMLElement {
  const state = currentState();
  const controls = document.createElement("div");
  controls.id = CONTROLS_ID;
  controls.dataset["state"] = state;

  if (state === "prep") {
    const status = document.createElement("p");
    status.className = "backstage-status";
    status.textContent = t("Status.Prep");
    controls.append(status);

    const unlocked = planPrep(snapshots()).lock.length;
    if (unlocked > 0) controls.append(button(tf("Button.LockMore", { count: unlocked }), "fa-user-lock", "prep"));
    controls.append(button(t("Button.Open"), "fa-lock-open", "open"));
  } else {
    controls.append(button(t("Button.Prep"), "fa-lock", "prep"));
  }
  return controls;
}

function renderControls(root: HTMLElement): void {
  root.querySelector(`#${CONTROLS_ID}`)?.remove();
  if (game.user?.isGM !== true) return;
  const controls = buildControls();
  const stats = root.querySelector("#performance-stats");
  if (stats) stats.before(controls);
  else root.append(controls);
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
    onChange: () => void ui.players?.render(),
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

Hooks.on("renderPlayers", (_app, element) => {
  renderControls(element);
});
