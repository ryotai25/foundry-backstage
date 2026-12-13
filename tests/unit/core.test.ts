import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  USER_ROLES,
  buildStateFile,
  stateFileIsStale,
  parseSavedRoles,
  parseState,
  planOpen,
  planPrep,
  type SavedRoles,
  type UserSnapshot,
} from "../../src/core.ts";

const { NONE, PLAYER, TRUSTED, ASSISTANT, GAMEMASTER } = USER_ROLES;

interface Table {
  readonly users: readonly UserSnapshot[];
  readonly saved: SavedRoles;
}

function user(id: string, role: number): UserSnapshot {
  return { id, role };
}

/** Apply both plans the way the Foundry layer does, so round trips can be tested. */
function applyPrep(table: Table): Table {
  const plan = planPrep(table.users, table.saved);
  return { users: table.users.map((u) => (plan.lock.includes(u.id) ? user(u.id, NONE) : u)), saved: plan.saved };
}

function applyOpen(table: Table): Table {
  const roles = new Map(planOpen(table.users, table.saved).restore.map((entry) => [entry.id, entry.role]));
  return { users: table.users.map((u) => user(u.id, roles.get(u.id) ?? u.role)), saved: {} };
}

const everyone: readonly UserSnapshot[] = [
  user("gm", GAMEMASTER),
  user("assistant", ASSISTANT),
  user("trusted", TRUSTED),
  user("player", PLAYER),
  user("banned", NONE),
];

describe("planPrep", () => {
  it("locks players and trusted players and remembers their roles", () => {
    const plan = planPrep(everyone, {});
    assert.deepEqual(plan.lock, ["trusted", "player"]);
    assert.deepEqual(plan.saved, { trusted: TRUSTED, player: PLAYER });
  });

  it("leaves Assistant GMs, Gamemasters and banned users alone", () => {
    const plan = planPrep([user("gm", GAMEMASTER), user("assistant", ASSISTANT), user("banned", NONE)], {});
    assert.deepEqual(plan, { lock: [], saved: {} });
  });

  it("keeps an earlier entry for a user who is still locked", () => {
    // An earlier prep changed the roles and then failed to record the state.
    const plan = planPrep([user("player", NONE), user("late", PLAYER)], { player: TRUSTED });
    assert.deepEqual(plan.lock, ["late"]);
    assert.deepEqual(plan.saved, { player: TRUSTED, late: PLAYER });
  });

  it("drops an earlier entry for a user who can log in, and for one who is gone", () => {
    const plan = planPrep([user("player", PLAYER), user("assistant", ASSISTANT)], { player: TRUSTED, assistant: PLAYER, gone: PLAYER });
    assert.deepEqual(plan.saved, { player: PLAYER });
  });
});

describe("planOpen", () => {
  it("restores the users on record who are still locked", () => {
    const plan = planOpen([user("trusted", NONE), user("player", NONE)], { trusted: TRUSTED, player: PLAYER });
    assert.deepEqual(plan.restore, [
      { id: "trusted", role: TRUSTED },
      { id: "player", role: PLAYER },
    ]);
  });

  it("skips users who are not on record", () => {
    assert.deepEqual(planOpen([user("banned", NONE), user("late", PLAYER)], {}).restore, []);
  });

  it("leaves a role alone that a GM changed during prep", () => {
    assert.deepEqual(planOpen([user("promoted", ASSISTANT), user("unlocked", PLAYER)], { promoted: PLAYER, unlocked: TRUSTED }).restore, []);
  });
});

describe("round trip", () => {
  it("prep then open gives everyone their role back", () => {
    const table = applyOpen(applyPrep({ users: everyone, saved: {} }));
    assert.deepEqual(table, { users: everyone, saved: {} });
  });

  it("a user banned by hand stays banned through any number of rounds", () => {
    let table: Table = { users: everyone, saved: {} };
    for (let round = 0; round < 3; round++) table = applyOpen(applyPrep(table));
    assert.equal(table.users.find((u) => u.id === "banned")?.role, NONE);
  });

  it("a second prep after a half-finished one loses nothing", () => {
    const table = applyOpen(applyPrep(applyPrep({ users: everyone, saved: {} })));
    assert.deepEqual(table.users, everyone);
  });
});

describe("parseSavedRoles", () => {
  it("keeps Player and Trusted Player entries only", () => {
    const stored = { a: PLAYER, b: TRUSTED, c: ASSISTANT, d: GAMEMASTER, e: NONE, f: "1", g: null };
    assert.deepEqual(parseSavedRoles(stored), { a: PLAYER, b: TRUSTED });
  });

  it("reads anything that is not an object as empty", () => {
    for (const value of [undefined, null, "", 1, true]) assert.deepEqual(parseSavedRoles(value), {});
  });
});

describe("state", () => {
  it("reads known states and falls back to open", () => {
    assert.equal(parseState("prep"), "prep");
    assert.equal(parseState("open"), "open");
    for (const value of ["closed", "", undefined, null, 1, true]) assert.equal(parseState(value), "open");
  });

  it("builds the state file", () => {
    assert.deepEqual(buildStateFile("my-world", "prep", new Date("2026-12-13T01:02:03Z")), {
      schema: 1,
      module: "backstage",
      world: "my-world",
      state: "prep",
      changedAt: "2026-12-13T01:02:03.000Z",
    });
  });

  it("calls the state file stale when it disagrees, and when it is missing during prep", () => {
    assert.equal(stateFileIsStale("prep", "prep"), false);
    assert.equal(stateFileIsStale("open", "open"), false);
    assert.equal(stateFileIsStale(undefined, "open"), false);
    assert.equal(stateFileIsStale("prep", "open"), true);
    assert.equal(stateFileIsStale("open", "prep"), true);
    assert.equal(stateFileIsStale(undefined, "prep"), true);
  });
});
