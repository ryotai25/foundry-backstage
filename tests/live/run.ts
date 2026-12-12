/**
 * Live verification: start a real Foundry server, drive it with headless
 * Chrome, and check what unit tests cannot — that the server really refuses a
 * locked-out player, that Foundry sends connected players back to the join
 * screen, and that the controls render.
 *
 *   npm run verify:live
 *
 * Not run in CI: it needs a licensed Foundry install and Chrome on this machine.
 * Configuration comes from the environment, or from `.env` (see `.env.example`).
 *
 * It only ever touches its own world (`backstage-test`), which it creates on
 * first run together with an empty stub system, inside the data path you name.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { launchBrowser, type Browser, type Page } from "./cdp.ts";
import type { LiveGlobals } from "./page-types.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FOUNDRY_APP = process.env["FOUNDRY_APP"] ?? "";
const DATA_PATH = process.env["FVTT_DATA_PATH"] ?? "";
const PORT = Number(process.env["FVTT_PORT"] ?? 30014);
const CDP_PORT = Number(process.env["CDP_PORT"] ?? 9224);
const ORIGIN = `http://localhost:${PORT}`;
const WORLD = "backstage-test";
const STUB_SYSTEM = "backstage-stub";
const SHOTS = join(REPO, "tests/live/shots");
/** Interface language for this run, and the module that translates Foundry itself into it (if any). */
const LANGUAGE = process.env["LIVE_LANG"] ?? "en";
const CORE_TRANSLATION = process.env["LIVE_CORE_TRANSLATION"] ?? (LANGUAGE === "ja" ? "foundryVTTja" : "");

/** Every user the checks create starts with this, and is deleted afterwards. */
const TAG = "bstest-";
const ROLE = { NONE: 0, PLAYER: 1, TRUSTED: 2, ASSISTANT: 3, GAMEMASTER: 4 } as const;

/* -------------------------------------------- */
/*  Setup                                       */
/* -------------------------------------------- */

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function preflight(): { generation: number; build: number } {
  const problems: string[] = [];
  if (FOUNDRY_APP === "") problems.push("FOUNDRY_APP is not set (the folder containing Foundry's main.mjs)");
  else if (!existsSync(join(FOUNDRY_APP, "main.mjs"))) problems.push(`No main.mjs in FOUNDRY_APP: ${FOUNDRY_APP}`);
  if (DATA_PATH === "") problems.push("FVTT_DATA_PATH is not set (a data path used for development only)");
  else if (!existsSync(join(DATA_PATH, "Config/license.json"))) problems.push(`No signed license in FVTT_DATA_PATH: ${DATA_PATH}`);
  if (PORT === 30000) problems.push("FVTT_PORT is 30000, Foundry's default; use another port so a real game is never touched");
  if (problems.length > 0) fail(`Live verification cannot start:\n  - ${problems.join("\n  - ")}\nSee .env.example.`);

  const manifest: unknown = JSON.parse(readFileSync(join(FOUNDRY_APP, "package.json"), "utf8"));
  const release = (manifest as { release?: { generation?: unknown; build?: unknown } }).release;
  if (typeof release?.generation !== "number" || typeof release.build !== "number") fail("Cannot read Foundry's release from package.json");
  return { generation: release.generation, build: release.build };
}

function writeJsonIfMissing(path: string, value: unknown): void {
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** True if anything is at the path, including a link whose target is gone. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Create the test world, its stub system and the module link, if they are not there yet. */
function ensureFixtures(release: { generation: number; build: number }): void {
  const data = join(DATA_PATH, "Data");
  const compatibility = { minimum: String(release.generation), verified: String(release.generation) };
  writeJsonIfMissing(join(data, "systems", STUB_SYSTEM, "system.json"), {
    id: STUB_SYSTEM,
    title: "Backstage Test Stub",
    description: "An empty game system, so the Backstage test world depends on no real one.",
    version: "1.0.0",
    compatibility: { minimum: "14", verified: "14" },
  });
  writeJsonIfMissing(join(data, "worlds", WORLD, "world.json"), {
    id: WORLD,
    title: "Backstage Test",
    system: STUB_SYSTEM,
    coreVersion: `${release.generation}.${release.build}`,
    systemVersion: "1.0.0",
    compatibility,
  });
  mkdirSync(join(data, "worlds", WORLD, "data"), { recursive: true });

  const link = join(data, "modules", "backstage");
  if (!present(link)) symlinkSync(REPO, link, "dir");
}

async function startFoundry(): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [join(FOUNDRY_APP, "main.mjs"), `--dataPath=${DATA_PATH}`, `--port=${PORT}`, `--world=${WORLD}`],
    { stdio: "ignore" },
  );
  let location = "";
  for (let i = 0; i < 300; i++) {
    try {
      const response = await fetch(ORIGIN, { redirect: "manual" });
      location = response.headers.get("location") ?? "";
      if (location.endsWith("/join")) return child;
    } catch {
      // Not listening yet.
    }
    if (child.exitCode !== null) throw new Error(`Foundry exited at startup (code ${child.exitCode}). Is the port in use?`);
    await sleep(200);
  }
  child.kill();
  throw new Error(`World ${WORLD} did not open (last redirect: ${location === "" ? "none" : location})`);
}

/* -------------------------------------------- */
/*  Page helpers                                */
/* -------------------------------------------- */

async function until(what: string, probe: () => Promise<boolean>, timeoutMs = 20_000): Promise<number> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await probe()) return Date.now() - start;
    await sleep(200);
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for: ${what}`);
}

/** Fill in the join form. Returns once the form is submitted; the outcome is for the caller to check. */
async function submitJoin(page: Page, name: string): Promise<void> {
  await page.nav(`${ORIGIN}/join`);
  const filled = await page.eval((userName: string, language: string) => {
    const live = globalThis as unknown as LiveGlobals;
    // The interface language is a client setting, kept in localStorage as JSON.
    localStorage.setItem("core.language", JSON.stringify(language));
    // Record the status of the join request, so a refusal can be told from a slow login.
    const original = globalThis.fetch;
    globalThis.fetch = async (...args): Promise<Response> => {
      const response = await original(...args);
      const [input, init] = args;
      if ((init?.method ?? "GET").toUpperCase() === "POST" && (typeof input === "string" ? input : "").includes("join")) {
        live.backstageJoinStatus = response.status;
      }
      return response;
    };
    // The user field is a <select name=userId> in most builds and a free-text <input name=username> in 14.366.
    const select = document.querySelector<HTMLSelectElement>("select[name=userId], select[name=userid]");
    const input = document.querySelector<HTMLInputElement>("input[name=username]");
    if (select) {
      const option = [...select.options].find((candidate) => candidate.textContent.trim() === userName);
      if (!option) return "no such user in the list";
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (input) {
      input.value = userName;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      return "no user field on the join page";
    }
    document.querySelector<HTMLButtonElement>("button[name=join]")?.click();
    return "ok";
  }, name, LANGUAGE);
  if (filled !== "ok") throw new Error(`Join as ${name}: ${filled}`);
}

const isReady = (page: Page): Promise<boolean> =>
  page.eval(() => (globalThis as unknown as LiveGlobals).game?.ready === true);

async function join_(page: Page, name: string): Promise<number> {
  await submitJoin(page, name);
  return until(`${name} to be in the game`, () => isReady(page), 40_000);
}

interface UserState {
  readonly role: number;
  readonly saved: unknown;
}

/** Roles of the test users and what Backstage has on record for them, by name without the tag. */
function userStates(page: Page): Promise<Record<string, UserState>> {
  return page.eval((tag: string) => {
    const live = globalThis as unknown as LiveGlobals;
    const states: Record<string, { role: number; saved: unknown }> = {};
    const stored = live.game?.settings.get("backstage", "savedRoles");
    const record: Record<string, unknown> = typeof stored === "object" && stored !== null ? { ...stored } : {};
    for (const user of live.game?.users.contents ?? []) {
      if (!user.name.startsWith(tag) && user.name !== "Gamemaster") continue;
      states[user.name.replace(tag, "")] = { role: user.role, saved: record[user.id] ?? null };
    }
    return states;
  }, TAG);
}

const moduleState = (page: Page): Promise<unknown> =>
  page.eval(() => (globalThis as unknown as LiveGlobals).game?.settings.get("backstage", "state"));

/** Open the Invitation Links window if it is not open, and report Backstage's checkboxes there (checked or not). */
function switchInputs(page: Page): Promise<boolean[]> {
  return page.eval(() => {
    const live = globalThis as unknown as LiveGlobals;
    if (!document.querySelector("#invitation-links")) {
      void new live.foundry.applications.sidebar.apps.InvitationLinks().render({ force: true });
    }
    return [...document.querySelectorAll<HTMLInputElement>('.backstage[data-host="invitations"] input[type=checkbox]')].map((input) => input.checked);
  });
}

/** What Backstage shows in the Players list right now: is its label visible, and its checkbox (null when hidden). */
function playersView(page: Page): Promise<{ label: boolean; checkbox: boolean | null }> {
  return page.eval(() => {
    const visible = (element: Element | null): element is HTMLElement => element !== null && element.getClientRects().length > 0;
    const input = document.querySelector<HTMLInputElement>("#players .backstage input[type=checkbox]");
    return { label: visible(document.querySelector("#players .backstage")), checkbox: visible(input) ? input.checked : null };
  });
}

/** Expand or collapse the Players list with its own caret. */
async function expandPlayers(page: Page, expanded: boolean): Promise<void> {
  await page.eval((want: boolean) => {
    const list = document.querySelector("#players");
    if (list?.classList.contains("expanded") !== want) document.querySelector<HTMLElement>("#players-expand")?.click();
  }, expanded);
  await until(`the Players list to be ${expanded ? "expanded" : "collapsed"}`, () =>
    page.eval((want: boolean) => document.querySelector("#players")?.classList.contains("expanded") === want, expanded),
  );
}

/** Click a Backstage checkbox, and answer the confirmation if one is expected. */
async function toggle(page: Page, where: "invitations" | "players", expectConfirm: boolean, beforeAnswer?: () => Promise<void>): Promise<void> {
  if (where === "invitations") await until("Backstage's checkbox in Invitation Links", async () => (await switchInputs(page)).length === 1);
  await page.eval((host: string) => {
    document.querySelector<HTMLInputElement>(`.backstage[data-host="${host}"] input[type=checkbox]`)?.click();
  }, where);
  if (!expectConfirm) return;
  await until("the confirmation dialog", () =>
    page.eval(() => document.querySelector('dialog button[data-action="yes"], .dialog button[data-action="yes"]') !== null),
  );
  const warning = await page.eval(() => document.querySelector("dialog .dialog-content, .dialog .dialog-content")?.textContent.trim() ?? "");
  check("the confirmation has every placeholder filled", warning !== "" && !/[{}]/.test(warning) && !/[A-Z]+\.[A-Za-z]/.test(warning), warning);
  await beforeAnswer?.();
  await page.eval(() => {
    document.querySelector<HTMLButtonElement>('dialog button[data-action="yes"], .dialog button[data-action="yes"]')?.click();
  });
}

async function stateFile(): Promise<unknown> {
  const response = await fetch(`${ORIGIN}/worlds/${WORLD}/backstage.json`, { cache: "no-store" });
  if (!response.ok) return `HTTP ${response.status}`;
  return (await response.json() as { state?: unknown }).state;
}

/** The state file as it lies on disk, which is how a tool reads it while the world is not running. */
function stateFileOnDisk(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(DATA_PATH, "Data/worlds", WORLD, "backstage.json"), "utf8"));
  return typeof parsed === "object" && parsed !== null ? { ...parsed } : {};
}

/** Click a Backstage checkbox and nothing more. False if there is none to click. */
function clickCheckbox(page: Page, where: "invitations" | "players"): Promise<boolean> {
  return page.eval((host: string) => {
    const input = document.querySelector<HTMLInputElement>(`.backstage[data-host="${host}"] input[type=checkbox]`);
    input?.click();
    return input !== null;
  }, where);
}

const dialogOpen = (page: Page): Promise<boolean> =>
  page.eval(() => document.querySelector('dialog button[data-action="yes"], .dialog button[data-action="yes"]') !== null);

function answer(page: Page, action: "yes" | "no"): Promise<void> {
  return page.eval((name: string) => {
    document.querySelector<HTMLButtonElement>(`dialog button[data-action="${name}"], .dialog button[data-action="${name}"]`)?.click();
  }, action);
}

/** Try to log in and report the server's answer to the join request. */
async function tryJoin(page: Page, name: string): Promise<{ status: number; ready: boolean }> {
  await submitJoin(page, name);
  await sleep(3000);
  return page.eval(() => ({
    status: (globalThis as unknown as LiveGlobals).backstageJoinStatus ?? 0,
    ready: (globalThis as unknown as LiveGlobals).game?.ready === true,
  }));
}

async function reload(page: Page): Promise<void> {
  await page.nav(`${ORIGIN}/game`);
  await until("the world to reload", () => isReady(page), 40_000);
}

function setPermissions(gm: Page, json: string): Promise<void> {
  return gm.eval(async (value: string) => {
    await (globalThis as unknown as LiveGlobals).game?.settings.set("core", "permissions", JSON.parse(value) as unknown);
  }, json);
}

/** The permission configuration in force, with settings changes reserved for Gamemasters. */
function permissionsWithoutSettings(gm: Page): Promise<string> {
  return gm.eval((role: typeof ROLE) => JSON.stringify({ ...(globalThis as unknown as LiveGlobals).game?.permissions, SETTINGS_MODIFY: [role.GAMEMASTER] }), ROLE);
}

/* -------------------------------------------- */
/*  Checks                                      */
/* -------------------------------------------- */

interface Result {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}
const results: Result[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : ` — ${detail}`}`);
}

function same(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

async function scenario(browser: Browser): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const gm = await browser.newPage();
  await join_(gm, "Gamemaster");
  const generation = await gm.eval(() => (globalThis as unknown as LiveGlobals).game?.release.generation ?? 0);
  const shot = async (page: Page, name: string): Promise<void> => {
    await sleep(600); // let the sidebar finish sliding
    await page.shot(join(SHOTS, `v${generation}-${LANGUAGE}-${name}.png`));
  };

  console.log("\nSetup");
  // Backstage on; the core translation on or off to match this run's language; nothing else.
  const changed = await gm.eval(async (translation: string) => {
    const game = (globalThis as unknown as LiveGlobals).game;
    if (!game) return false;
    const current = game.settings.get("core", "moduleConfiguration");
    const before: Record<string, unknown> = typeof current === "object" && current !== null ? { ...current } : {};
    const wanted: Record<string, boolean> = { backstage: true };
    if (translation !== "" && game.modules.get(translation) !== undefined) wanted[translation] = true;
    const same = Object.keys({ ...before, ...wanted }).every((id) => (before[id] === true) === (wanted[id] === true));
    if (!same) await game.settings.set("core", "moduleConfiguration", wanted);
    return !same;
  }, CORE_TRANSLATION);
  if (changed) {
    await gm.nav(`${ORIGIN}/game`);
    await until("the world to reload with its modules", () => isReady(gm), 40_000);
  }
  if (CORE_TRANSLATION !== "") {
    check(
      `core translation ${CORE_TRANSLATION} is active`,
      await gm.eval((id: string) => (globalThis as unknown as LiveGlobals).game?.modules.get(id)?.active === true, CORE_TRANSLATION),
    );
  }
  if (CORE_TRANSLATION === "" && LANGUAGE !== "en") {
    const state = await gm.eval(() => {
      const game = (globalThis as unknown as LiveGlobals).game;
      return JSON.stringify({ configuration: game?.settings.get("core", "moduleConfiguration"), ja: game?.modules.get("foundryVTTja")?.active });
    });
    check("the core translation module is switched off (Foundry still loads it if it is the server's default language)", !state.includes('"ja":true'), state);
  }
  check(
    "module is active",
    await gm.eval(() => (globalThis as unknown as LiveGlobals).game?.modules.get("backstage")?.active === true),
  );

  // Leftovers from an interrupted run would skew every count below.
  await cleanup(gm);
  await gm.eval(async (tag: string, role: typeof ROLE) => {
    const users = (globalThis as unknown as LiveGlobals).game?.users.documentClass;
    await users?.create({ name: `${tag}player`, role: role.PLAYER });
    await users?.create({ name: `${tag}trusted`, role: role.TRUSTED });
    await users?.create({ name: `${tag}changed`, role: role.TRUSTED });
    await users?.create({ name: `${tag}assistant`, role: role.ASSISTANT });
    // As if this user had written a role onto their own record before being banned.
    await users?.create({ name: `${tag}banned`, role: role.NONE, flags: { backstage: { savedRole: role.TRUSTED } } });
  }, TAG, ROLE);

  console.log("\nOpen");
  check("state starts as open", (await moduleState(gm)) === "open");
  await until("the switch in Invitation Links", async () => (await switchInputs(gm)).length === 1);
  check("GM sees one unchecked checkbox in Invitation Links", same(await switchInputs(gm), [false]));
  const hint = await gm.eval(() => document.querySelector('.backstage[data-host="invitations"] .hint')?.textContent ?? "");
  check("the hint has every placeholder filled", hint !== "" && !/[{}]/.test(hint) && !hint.includes("USER.") && !hint.includes("PACKAGE."), hint);
  check(
    "the Settings sidebar is left alone",
    await gm.eval(() => document.querySelector("#sidebar .backstage, #settings .backstage") === null),
  );
  check("the collapsed Players list shows nothing while open", same(await playersView(gm), { label: false, checkbox: null }), JSON.stringify(await playersView(gm)));
  await expandPlayers(gm, true);
  check("the expanded Players list shows the unchecked checkbox", same(await playersView(gm), { label: true, checkbox: false }), JSON.stringify(await playersView(gm)));
  await shot(gm, "0-open-players-expanded");
  await expandPlayers(gm, false);
  await shot(gm, "1-open-gm");

  const player = await browser.newPage();
  const joinMs = await join_(player, `${TAG}player`);
  check("player can join while open", true, `${joinMs} ms`);
  check(
    "player sees no Backstage controls",
    await player.eval(() => {
      const live = globalThis as unknown as LiveGlobals;
      live.ui?.sidebar?.expand?.();
      live.ui?.sidebar?.changeTab("settings", "primary");
      return document.querySelector(".backstage") === null;
    }),
  );
  // A player may edit flags on their own user. The forged value must not survive prep.
  await player.eval(async (role: typeof ROLE) => {
    await (globalThis as unknown as LiveGlobals).game?.user.setFlag("backstage", "savedRole", role.GAMEMASTER);
  }, ROLE);

  console.log("\nStart prep (Gamemaster)");
  await toggle(gm, "invitations", true, () => shot(gm, "2a-confirm"));
  await until("state to become prep", async () => (await moduleState(gm)) === "prep");
  let states = await userStates(gm);
  check("player is locked, real role on record whatever the forged flag says", same(states["player"], { role: ROLE.NONE, saved: ROLE.PLAYER }), JSON.stringify(states["player"]));
  check("trusted player is locked, role saved", same(states["trusted"], { role: ROLE.NONE, saved: ROLE.TRUSTED }), JSON.stringify(states["trusted"]));
  check("assistant GM is untouched", same(states["assistant"], { role: ROLE.ASSISTANT, saved: null }), JSON.stringify(states["assistant"]));
  check("gamemaster is untouched", same(states["Gamemaster"], { role: ROLE.GAMEMASTER, saved: null }), JSON.stringify(states["Gamemaster"]));
  check("banned user is untouched", same(states["banned"], { role: ROLE.NONE, saved: null }), JSON.stringify(states["banned"]));
  check("state file says prep", (await stateFile()) === "prep", String(await stateFile()));
  const onDisk = stateFileOnDisk();
  check(
    "the state file on disk has the documented shape",
    onDisk["schema"] === 1 && onDisk["module"] === "backstage" && onDisk["world"] === WORLD && onDisk["state"] === "prep"
      && typeof onDisk["changedAt"] === "string" && new Date(onDisk["changedAt"]).toISOString() === onDisk["changedAt"]
      && Object.keys(onDisk).length === 5,
    JSON.stringify(onDisk),
  );

  const kickedMs = await until("the connected player to be sent to the join screen", () =>
    player.eval(() => location.pathname.endsWith("/join")),
  );
  check("connected player is returned to the join screen by Foundry", true, `${kickedMs} ms`);

  await submitJoin(player, `${TAG}player`);
  await sleep(3000);
  const refused = await player.eval(() => ({
    status: (globalThis as unknown as LiveGlobals).backstageJoinStatus ?? 0,
    ready: (globalThis as unknown as LiveGlobals).game?.ready === true,
    path: location.pathname,
  }));
  check("server refuses the player's login with 401", refused.status === 401 && !refused.ready, JSON.stringify(refused));
  await shot(player, "2c-prep-player-refused");

  await until("the checked checkbox in Invitation Links", async () => same(await switchInputs(gm), [true]));
  check("Invitation Links shows the checkbox checked", true);
  check("the collapsed Players list shows only the state's name during prep", same(await playersView(gm), { label: true, checkbox: null }), JSON.stringify(await playersView(gm)));
  await shot(gm, "3-prep-gm");

  console.log("\nDuring prep");
  await gm.eval(async (tag: string, role: typeof ROLE) => {
    const game = (globalThis as unknown as LiveGlobals).game;
    await game?.users.documentClass.create({ name: `${tag}late`, role: role.PLAYER });
    await game?.users.getName(`${tag}changed`)?.update({ role: role.ASSISTANT });
  }, TAG, ROLE);
  await sleep(1000);
  check("the checkbox stays checked when users change during prep", same(await switchInputs(gm), [true]));
  states = await userStates(gm);
  check("roles saved earlier are undisturbed", same(states["trusted"], { role: ROLE.NONE, saved: ROLE.TRUSTED }), JSON.stringify(states["trusted"]));

  console.log("\nOpen (Gamemaster)");
  await toggle(gm, "invitations", false);
  await until("state to become open", async () => (await moduleState(gm)) === "open");
  await until("the record to clear", async () => Object.values(await userStates(gm)).every((state) => state.saved === null));
  states = await userStates(gm);
  check("player is restored", same(states["player"], { role: ROLE.PLAYER, saved: null }), JSON.stringify(states["player"]));
  check("trusted player is restored", same(states["trusted"], { role: ROLE.TRUSTED, saved: null }), JSON.stringify(states["trusted"]));
  check("user created during prep is left as created", same(states["late"], { role: ROLE.PLAYER, saved: null }), JSON.stringify(states["late"]));
  check("role changed by hand during prep is kept, record cleared", same(states["changed"], { role: ROLE.ASSISTANT, saved: null }), JSON.stringify(states["changed"]));
  check("banned user is still banned, forged flag or not", same(states["banned"], { role: ROLE.NONE, saved: null }), JSON.stringify(states["banned"]));
  check("state file says open", (await stateFile()) === "open", String(await stateFile()));
  check("no prep marker remains", (await gm.eval(() => document.querySelector('.backstage[data-state="prep"]') === null)) && same(await switchInputs(gm), [false]));

  // Foundry issue #13161: a user who was kicked could not rejoin for minutes. Rejoin at once.
  try {
    const rejoinMs = await join_(player, `${TAG}player`);
    check("kicked player can rejoin right after opening", true, `${rejoinMs} ms`);
  } catch (error) {
    check("kicked player can rejoin right after opening", false, error instanceof Error ? error.message : String(error));
  }

  console.log("\nAssistant GM");
  await gm.eval(async (tag: string, role: typeof ROLE) => {
    await (globalThis as unknown as LiveGlobals).game?.users.getName(`${tag}changed`)?.update({ role: role.TRUSTED });
  }, TAG, ROLE);
  const assistant = await browser.newPage();
  await join_(assistant, `${TAG}assistant`);
  await until("the switch for the assistant GM", async () => (await switchInputs(assistant)).length === 1);
  check("assistant GM sees the checkbox", true);
  await toggle(assistant, "invitations", true);
  await until("state to become prep", async () => (await moduleState(assistant)) === "prep");
  states = await userStates(gm);
  check("assistant GM can start prep", states["player"]?.role === ROLE.NONE && states["trusted"]?.role === ROLE.NONE, JSON.stringify(states));
  check("the other GM's screen follows", same(await switchInputs(gm), [true]) && (await moduleState(gm)) === "prep");
  check("state file says prep", (await stateFile()) === "prep", String(await stateFile()));
  // End prep from the expanded Players list this time.
  await expandPlayers(assistant, true);
  await until("the checkbox in the expanded Players list", async () => (await playersView(assistant)).checkbox === true);
  await shot(assistant, "5-prep-players-expanded");
  await toggle(assistant, "players", false);
  await until("state to become open", async () => (await moduleState(assistant)) === "open");
  await until("the record to clear", async () => Object.values(await userStates(gm)).every((state) => state.saved === null));
  states = await userStates(gm);
  check("assistant GM can open", states["player"]?.role === ROLE.PLAYER && states["trusted"]?.role === ROLE.TRUSTED, JSON.stringify(states));

  console.log("\nAssistant GM without the permission to modify settings");
  // Switching writes world settings. Without that permission the roles would change and the state could not be recorded.
  const original = await gm.eval(() => JSON.stringify((globalThis as unknown as LiveGlobals).game?.settings.get("core", "permissions") ?? {}));
  try {
    await setPermissions(gm, await permissionsWithoutSettings(gm));
    await assistant.nav(`${ORIGIN}/game`);
    await until("the assistant GM's world to reload", () => isReady(assistant), 40_000);
    await expandPlayers(assistant, true);
    await sleep(1000);
    check("an assistant GM who may not modify settings gets no checkbox", same(await switchInputs(assistant), []) && same(await playersView(assistant), { label: false, checkbox: null }), JSON.stringify(await playersView(assistant)));
    check("the Gamemaster still has it", same(await switchInputs(gm), [false]));
    check("nothing was switched", (await moduleState(gm)) === "open" && (await userStates(gm))["player"]?.role === ROLE.PLAYER);
  } finally {
    await setPermissions(gm, original);
  }

  console.log("\nDeclining the confirmation");
  await until("the checkbox", async () => same(await switchInputs(gm), [false]));
  await clickCheckbox(gm, "invitations");
  await until("the confirmation dialog", () => dialogOpen(gm));
  await answer(gm, "no");
  await until("the dialog to close", async () => !(await dialogOpen(gm)));
  await sleep(500);
  states = await userStates(gm);
  check(
    "declining changes nothing and unticks the checkbox",
    (await moduleState(gm)) === "open" && same(await switchInputs(gm), [false]) && states["player"]?.role === ROLE.PLAYER && states["player"].saved === null,
    JSON.stringify(states["player"]),
  );

  console.log("\nPermission taken away while the checkbox is on screen");
  await reload(assistant);
  await until("the assistant GM's checkbox", async () => same(await switchInputs(assistant), [false]));
  try {
    await setPermissions(gm, await permissionsWithoutSettings(gm));
    await sleep(1000);
    const stillShown = await clickCheckbox(assistant, "invitations");
    await sleep(2000);
    states = await userStates(gm);
    check(
      "a click then does nothing but take the checkbox away: no dialog, no switch",
      !(await dialogOpen(assistant)) && (await moduleState(gm)) === "open" && states["player"]?.role === ROLE.PLAYER && same(await switchInputs(assistant), []),
      `checkbox was ${stillShown ? "still on screen" : "already gone"}; after the click: ${JSON.stringify(await switchInputs(assistant))}`,
    );
  } finally {
    await setPermissions(gm, original);
  }

  console.log("\nA prep that changed the roles and then failed to record the state");
  await gm.eval(async (tag: string, role: typeof ROLE) => {
    const game = (globalThis as unknown as LiveGlobals).game;
    const user = game?.users.getName(`${tag}player`);
    if (!game || !user) return;
    await game.settings.set("backstage", "savedRoles", { [user.id]: role.PLAYER });
    await user.update({ role: role.NONE });
  }, TAG, ROLE);
  check("(set up) player is locked, on record, and the state still says open", (await moduleState(gm)) === "open" && same((await userStates(gm))["player"], { role: ROLE.NONE, saved: ROLE.PLAYER }));
  await toggle(gm, "invitations", true);
  await until("state to become prep", async () => (await moduleState(gm)) === "prep");
  states = await userStates(gm);
  check("a second attempt completes and keeps the earlier record", same(states["player"], { role: ROLE.NONE, saved: ROLE.PLAYER }) && same(states["trusted"], { role: ROLE.NONE, saved: ROLE.TRUSTED }), JSON.stringify(states));
  await toggle(gm, "invitations", false);
  await until("state to become open", async () => (await moduleState(gm)) === "open");
  await until("the record to clear", async () => Object.values(await userStates(gm)).every((state) => state.saved === null));
  check("and ending it gives the role back", (await userStates(gm))["player"]?.role === ROLE.PLAYER);

  console.log("\nTwo GMs at the same moment");
  await reload(assistant);
  await until("both checkboxes", async () => same(await switchInputs(gm), [false]) && same(await switchInputs(assistant), [false]));
  await Promise.all([clickCheckbox(gm, "invitations"), clickCheckbox(assistant, "invitations")]);
  await until("both confirmation dialogs", async () => (await dialogOpen(gm)) && (await dialogOpen(assistant)));
  await Promise.all([answer(gm, "yes"), answer(assistant, "yes")]);
  await until("state to become prep", async () => (await moduleState(gm)) === "prep");
  await sleep(2500);
  states = await userStates(gm);
  const locked = (["player", "trusted", "changed", "late"] as const).map((name) => states[name]);
  check(
    "both starting prep at once: everyone locked, every role on record",
    (await moduleState(assistant)) === "prep" && same(locked, [
      { role: ROLE.NONE, saved: ROLE.PLAYER },
      { role: ROLE.NONE, saved: ROLE.TRUSTED },
      { role: ROLE.NONE, saved: ROLE.TRUSTED },
      { role: ROLE.NONE, saved: ROLE.PLAYER },
    ]),
    JSON.stringify(locked),
  );
  await until("both checkboxes checked", async () => same(await switchInputs(gm), [true]) && same(await switchInputs(assistant), [true]));
  await Promise.all([clickCheckbox(gm, "invitations"), clickCheckbox(assistant, "invitations")]);
  await until("state to become open", async () => (await moduleState(gm)) === "open");
  await sleep(2500);
  states = await userStates(gm);
  const unlocked = (["player", "trusted", "changed", "late"] as const).map((name) => states[name]);
  check(
    "both ending prep at once: everyone restored, record empty",
    (await moduleState(assistant)) === "open" && same(unlocked, [
      { role: ROLE.PLAYER, saved: null },
      { role: ROLE.TRUSTED, saved: null },
      { role: ROLE.TRUSTED, saved: null },
      { role: ROLE.PLAYER, saved: null },
    ]),
    JSON.stringify(unlocked),
  );

  console.log("\nModule disabled during prep");
  await toggle(gm, "invitations", true);
  await until("state to become prep", async () => (await moduleState(gm)) === "prep");
  const setActive = (active: boolean): Promise<void> =>
    gm.eval(async (on: boolean) => {
      const game = (globalThis as unknown as LiveGlobals).game;
      if (!game) return;
      const current = game.settings.get("core", "moduleConfiguration");
      await game.settings.set("core", "moduleConfiguration", { ...(typeof current === "object" ? current : {}), backstage: on });
    }, active);
  await setActive(false);
  await reload(gm);
  check(
    "with the module off, its controls are gone",
    await gm.eval(() => (globalThis as unknown as LiveGlobals).game?.modules.get("backstage")?.active !== true && document.querySelector(".backstage") === null),
  );
  const whileOff = await tryJoin(player, `${TAG}player`);
  check("and players stay locked out (as the README warns)", whileOff.status === 401 && !whileOff.ready, JSON.stringify(whileOff));
  await setActive(true);
  await reload(gm);
  await until("the checked checkbox to come back", async () => same(await switchInputs(gm), [true]));
  await toggle(gm, "invitations", false);
  await until("state to become open", async () => (await moduleState(gm)) === "open");
  await until("the record to clear", async () => Object.values(await userStates(gm)).every((state) => state.saved === null));
  states = await userStates(gm);
  check("turning it back on and ending prep restores everyone", states["player"]?.role === ROLE.PLAYER && states["trusted"]?.role === ROLE.TRUSTED, JSON.stringify(states));

  // Left in prep on purpose: the server is restarted next.
  await toggle(gm, "invitations", true);
  await until("state to become prep", async () => (await moduleState(gm)) === "prep");
  await until("the state file to say prep", async () => (await stateFile()) === "prep");
}

/** What a hosted table does every day: the server stops during prep and comes back later. */
async function afterRestart(browser: Browser): Promise<void> {
  console.log("\nAfter a server restart during prep");
  const player = await browser.newPage();
  const refused = await tryJoin(player, `${TAG}player`);
  check("the player is still refused with 401", refused.status === 401 && !refused.ready, JSON.stringify(refused));

  const gm = await browser.newPage();
  await join_(gm, "Gamemaster");
  await until("the checked checkbox", async () => same(await switchInputs(gm), [true]));
  let states = await userStates(gm);
  check("the state and the record survived", (await moduleState(gm)) === "prep" && same(states["player"], { role: ROLE.NONE, saved: ROLE.PLAYER }), JSON.stringify(states["player"]));

  await toggle(gm, "invitations", false);
  await until("state to become open", async () => (await moduleState(gm)) === "open");
  await until("the record to clear", async () => Object.values(await userStates(gm)).every((state) => state.saved === null));
  states = await userStates(gm);
  check("ending prep restores everyone", states["player"]?.role === ROLE.PLAYER && states["trusted"]?.role === ROLE.TRUSTED, JSON.stringify(states));
  await until("the state file to say open", async () => (await stateFile()) === "open");
  check("the state file on disk says open", stateFileOnDisk()["state"] === "open");
  try {
    check("the player can join again", true, `${await join_(player, `${TAG}player`)} ms`);
  } catch (error) {
    check("the player can join again", false, error instanceof Error ? error.message : String(error));
  }

  await cleanup(gm);
}

/** Leave the world open and without test users, whatever state a run stopped in. */
async function cleanup(gm: Page): Promise<void> {
  await gm.eval(async (tag: string) => {
    const game = (globalThis as unknown as LiveGlobals).game;
    if (!game) return;
    const ids = game.users.contents.filter((user) => user.name.startsWith(tag)).map((user) => user.id);
    if (ids.length > 0) await game.users.documentClass.deleteDocuments(ids);
    if (game.modules.get("backstage")?.active === true) {
      await game.settings.set("backstage", "savedRoles", {});
      await game.settings.set("backstage", "state", "open");
    }
  }, TAG);
}

/* -------------------------------------------- */
/*  Gallery                                     */
/* -------------------------------------------- */

/** One page with every screenshot on disk: a row per step, a column per Foundry generation and language. */
function writeGallery(): string {
  const files = readdirSync(SHOTS).filter((file) => file.endsWith(".png")).sort();
  const variants = new Set<string>();
  const steps = new Map<string, Map<string, string>>();
  for (const file of files) {
    const match = /^(v\d+-[a-z]+)-(.+)\.png$/.exec(file);
    const variant = match?.[1];
    const step = match?.[2];
    if (variant === undefined || step === undefined) continue;
    variants.add(variant);
    const row = steps.get(step) ?? new Map<string, string>();
    row.set(variant, file);
    steps.set(step, row);
  }
  const columns = [...variants].sort();
  const cell = (file: string | undefined): string =>
    file === undefined ? "<td></td>" : `<td><a href="${file}" target="_blank"><img src="${file}" loading="lazy"></a></td>`;
  const rows = [...steps.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([step, row]) => `<tr><th>${step}</th>${columns.map((variant) => cell(row.get(variant))).join("")}</tr>`);
  const html = `<!DOCTYPE html>
<meta charset="utf-8">
<title>Backstage screenshots</title>
<style>
  body { margin: 16px; background: #16161a; color: #ddd; font: 14px system-ui, sans-serif; }
  table { border-collapse: collapse; }
  th, td { padding: 6px; vertical-align: top; text-align: left; }
  thead th { position: sticky; top: 0; background: #16161a; }
  tbody th { white-space: nowrap; font-weight: normal; }
  img { display: block; width: ${columns.length > 2 ? 620 : 900}px; border: 1px solid #444; }
</style>
<table>
<thead><tr><th>step</th>${columns.map((variant) => `<th>${variant}</th>`).join("")}</tr></thead>
<tbody>
${rows.join("\n")}
</tbody>
</table>
`;
  const path = join(SHOTS, "index.html");
  writeFileSync(path, html);
  return path;
}

/* -------------------------------------------- */
/*  Main                                        */
/* -------------------------------------------- */

const release = preflight();
if (process.env["SKIP_BUILD"] !== "1") {
  const built = spawnSync("npm", ["run", "build"], { cwd: REPO, encoding: "utf8" });
  if (built.status !== 0) fail(`Build failed:\n${built.stdout}${built.stderr}`);
}
ensureFixtures(release);

console.log(`Starting Foundry ${release.generation}.${release.build} at ${ORIGIN} (world ${WORLD}, language ${LANGUAGE})`);
let foundryProcess = await startFoundry();
let browser: Browser | undefined;
try {
  browser = await launchBrowser(CDP_PORT);
  await scenario(browser);

  await browser.close();
  browser = undefined;
  const stopped = new Promise((done) => foundryProcess.once("exit", done));
  foundryProcess.kill();
  await stopped;
  console.log("\nServer stopped during prep");
  check("the state file on disk says prep while nothing is running", stateFileOnDisk()["state"] === "prep", JSON.stringify(stateFileOnDisk()));
  foundryProcess = await startFoundry();
  browser = await launchBrowser(CDP_PORT);
  await afterRestart(browser);
} catch (error) {
  check("the run completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close();
  foundryProcess.kill();
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${"─".repeat(60)}`);
if (failed.length > 0) {
  console.error(`Live verification FAILED: ${results.length - failed.length}/${results.length} passed`);
  for (const result of failed) console.error(`  - ${result.name}: ${result.detail}`);
  process.exit(1);
}
console.log(`Live verification passed: ${results.length} checks on Foundry ${release.generation}.${release.build}`);
console.log(`Screenshots: ${writeGallery()}`);
