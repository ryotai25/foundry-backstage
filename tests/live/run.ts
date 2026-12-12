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
    compatibility: { minimum: "13", verified: "14" },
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

/** Roles and saved-role flags of the test users, by name without the tag. */
function userStates(page: Page): Promise<Record<string, UserState>> {
  return page.eval((tag: string) => {
    const live = globalThis as unknown as LiveGlobals;
    const states: Record<string, { role: number; saved: unknown }> = {};
    for (const user of live.game?.users.contents ?? []) {
      if (!user.name.startsWith(tag) && user.name !== "Gamemaster") continue;
      states[user.name.replace(tag, "")] = { role: user.role, saved: user.flags["backstage"]?.["savedRole"] ?? null };
    }
    return states;
  }, TAG);
}

const moduleState = (page: Page): Promise<unknown> =>
  page.eval(() => (globalThis as unknown as LiveGlobals).game?.settings.get("backstage", "state"));

/** Open the Invitation Links window if it is not open, and report the labels of Backstage's buttons there. */
function switchButtons(page: Page): Promise<string[]> {
  return page.eval(() => {
    const live = globalThis as unknown as LiveGlobals;
    if (!document.querySelector("#invitation-links")) {
      void new live.foundry.applications.sidebar.apps.InvitationLinks().render({ force: true });
    }
    return [...document.querySelectorAll('.backstage[data-host="invitations"] button')].map((element) => element.textContent.trim());
  });
}

/** What Backstage shows in the Players list right now: visible badge, visible switch label. */
function playersView(page: Page): Promise<{ badge: boolean; button: string | null }> {
  return page.eval(() => {
    const visible = (element: Element | null): element is HTMLElement => element !== null && element.getClientRects().length > 0;
    const toggle = document.querySelector("#players .backstage-switch");
    return {
      badge: visible(document.querySelector("#players .backstage-badge")),
      button: visible(toggle) ? toggle.textContent.trim() : null,
    };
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

/** Click one of Backstage's buttons by position, and answer the confirmation if one appears. */
async function press(page: Page, index: number, expectConfirm: boolean, beforeAnswer?: () => Promise<void>): Promise<void> {
  await until("Backstage's buttons in Invitation Links", async () => (await switchButtons(page)).length > index);
  await page.eval((position: number) => {
    document.querySelectorAll<HTMLButtonElement>('.backstage[data-host="invitations"] button')[position]?.click();
  }, index);
  if (!expectConfirm) return;
  await until("the confirmation dialog", () =>
    page.eval(() => document.querySelector('dialog button[data-action="yes"], .dialog button[data-action="yes"]') !== null),
  );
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
    await users?.create({ name: `${tag}banned`, role: role.NONE });
  }, TAG, ROLE);

  console.log("\nOpen");
  check("state starts as open", (await moduleState(gm)) === "open");
  await until("the switch in Invitation Links", async () => (await switchButtons(gm)).length === 1);
  check("GM sees one button in Invitation Links: start prep", true, (await switchButtons(gm)).join(" | "));
  check(
    "the Settings sidebar is left alone",
    await gm.eval(() => document.querySelector("#sidebar .backstage, #settings .backstage") === null),
  );
  check("the collapsed Players list shows nothing while open", same(await playersView(gm), { badge: false, button: null }), JSON.stringify(await playersView(gm)));
  await expandPlayers(gm, true);
  check("the expanded Players list offers to start prep", (await playersView(gm)).button !== null && !(await playersView(gm)).badge, JSON.stringify(await playersView(gm)));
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
  await press(gm, 0, true, () => shot(gm, "2a-confirm"));
  await until("state to become prep", async () => (await moduleState(gm)) === "prep");
  await shot(gm, "2b-prep-started");
  let states = await userStates(gm);
  check("player is locked, real role saved over the forged flag", same(states["player"], { role: ROLE.NONE, saved: ROLE.PLAYER }), JSON.stringify(states["player"]));
  check("trusted player is locked, role saved", same(states["trusted"], { role: ROLE.NONE, saved: ROLE.TRUSTED }), JSON.stringify(states["trusted"]));
  check("assistant GM is untouched", same(states["assistant"], { role: ROLE.ASSISTANT, saved: null }), JSON.stringify(states["assistant"]));
  check("gamemaster is untouched", same(states["Gamemaster"], { role: ROLE.GAMEMASTER, saved: null }), JSON.stringify(states["Gamemaster"]));
  check("banned user is untouched", same(states["banned"], { role: ROLE.NONE, saved: null }), JSON.stringify(states["banned"]));
  check("state file says prep", (await stateFile()) === "prep", String(await stateFile()));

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

  await until("the state in Invitation Links", async () => {
    await switchButtons(gm);
    return gm.eval(() => document.querySelector('.backstage[data-host="invitations"][data-state="prep"] label.backstage-state') !== null);
  });
  check("Invitation Links shows the prep state and one button", (await switchButtons(gm)).length === 1, (await switchButtons(gm)).join(" | "));
  check("the collapsed Players list shows only a badge during prep", same({ ...(await playersView(gm)) }, { badge: true, button: null }), JSON.stringify(await playersView(gm)));
  await shot(gm, "3-prep-gm");

  console.log("\nDuring prep");
  await gm.eval(async (tag: string, role: typeof ROLE) => {
    const game = (globalThis as unknown as LiveGlobals).game;
    await game?.users.documentClass.create({ name: `${tag}late`, role: role.PLAYER });
    await game?.users.getName(`${tag}changed`)?.update({ role: role.PLAYER });
  }, TAG, ROLE);
  await until("the lock-more button", async () => (await switchButtons(gm)).length === 2);
  const during = await switchButtons(gm);
  check("a second button offers to apply prep again while someone can log in", during.length === 2, during.join(" | "));
  await shot(gm, "4-prep-lock-more");
  // Lock only the late user: put the hand-changed one back to what a GM would leave it as, after the press.
  await gm.eval(async (tag: string, role: typeof ROLE) => {
    await (globalThis as unknown as LiveGlobals).game?.users.getName(`${tag}changed`)?.update({ role: role.ASSISTANT });
  }, TAG, ROLE);
  await press(gm, 0, true);
  await until("the late user to be locked", async () => (await userStates(gm))["late"]?.role === ROLE.NONE);
  states = await userStates(gm);
  check("user created during prep is locked by lock-more", same(states["late"], { role: ROLE.NONE, saved: ROLE.PLAYER }), JSON.stringify(states["late"]));
  check("lock-more does not disturb roles saved earlier", same(states["trusted"], { role: ROLE.NONE, saved: ROLE.TRUSTED }), JSON.stringify(states["trusted"]));

  console.log("\nOpen (Gamemaster)");
  const buttons = await switchButtons(gm);
  await press(gm, buttons.length - 1, false);
  await until("state to become open", async () => (await moduleState(gm)) === "open");
  await until("flags to clear", async () => Object.values(await userStates(gm)).every((state) => state.saved === null));
  states = await userStates(gm);
  check("player is restored", same(states["player"], { role: ROLE.PLAYER, saved: null }), JSON.stringify(states["player"]));
  check("trusted player is restored", same(states["trusted"], { role: ROLE.TRUSTED, saved: null }), JSON.stringify(states["trusted"]));
  check("late user is restored", same(states["late"], { role: ROLE.PLAYER, saved: null }), JSON.stringify(states["late"]));
  check("role changed by hand during prep is kept, flag cleared", same(states["changed"], { role: ROLE.ASSISTANT, saved: null }), JSON.stringify(states["changed"]));
  check("banned user is still banned", same(states["banned"], { role: ROLE.NONE, saved: null }), JSON.stringify(states["banned"]));
  check("state file says open", (await stateFile()) === "open", String(await stateFile()));
  check("no prep marker remains", await gm.eval(() => document.querySelector('.backstage[data-state="prep"], .backstage-badge') === null));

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
  await until("the switch for the assistant GM", async () => (await switchButtons(assistant)).length === 1);
  check("assistant GM sees the button", true);
  await press(assistant, 0, true);
  await until("state to become prep", async () => (await moduleState(assistant)) === "prep");
  states = await userStates(gm);
  check("assistant GM can start prep", states["player"]?.role === ROLE.NONE && states["trusted"]?.role === ROLE.NONE, JSON.stringify(states));
  check("the other GM's screen follows", (await switchButtons(gm)).length === 1 && (await moduleState(gm)) === "prep");
  check("state file says prep", (await stateFile()) === "prep", String(await stateFile()));
  // End prep from the expanded Players list this time.
  await expandPlayers(assistant, true);
  await until("the switch in the expanded Players list", async () => (await playersView(assistant)).button !== null);
  await shot(assistant, "5-prep-players-expanded");
  await assistant.eval(() => {
    document.querySelector<HTMLButtonElement>("#players .backstage-switch")?.click();
  });
  await until("state to become open", async () => (await moduleState(assistant)) === "open");
  await until("flags to clear", async () => Object.values(await userStates(gm)).every((state) => state.saved === null));
  states = await userStates(gm);
  check("assistant GM can open", states["player"]?.role === ROLE.PLAYER && states["trusted"]?.role === ROLE.TRUSTED, JSON.stringify(states));

  await cleanup(gm);
}

/** Leave the world open and without test users, whatever state a run stopped in. */
async function cleanup(gm: Page): Promise<void> {
  await gm.eval(async (tag: string) => {
    const game = (globalThis as unknown as LiveGlobals).game;
    if (!game) return;
    const ids = game.users.contents.filter((user) => user.name.startsWith(tag)).map((user) => user.id);
    if (ids.length > 0) await game.users.documentClass.deleteDocuments(ids);
    if (game.modules.get("backstage")?.active === true) await game.settings.set("backstage", "state", "open");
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
const foundryProcess = await startFoundry();
let browser: Browser | undefined;
try {
  browser = await launchBrowser(CDP_PORT);
  await scenario(browser);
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
