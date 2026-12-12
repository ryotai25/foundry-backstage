import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  USER_ROLES,
  buildStateFile,
  parseState,
  planOpen,
  planPrep,
  type UserSnapshot,
} from "../../src/core.ts";

const { NONE, PLAYER, TRUSTED, ASSISTANT, GAMEMASTER } = USER_ROLES;

function user(id: string, role: number, savedRole?: unknown): UserSnapshot {
  return { id, role, savedRole };
}

/** Apply both plans the way the Foundry layer does, so round trips can be tested. */
function applyPrep(users: readonly UserSnapshot[]): UserSnapshot[] {
  const plan = new Map(planPrep(users).lock.map((entry) => [entry.id, entry.savedRole]));
  return users.map((u) => {
    const savedRole = plan.get(u.id);
    return savedRole === undefined ? u : user(u.id, NONE, savedRole);
  });
}

function applyOpen(users: readonly UserSnapshot[]): UserSnapshot[] {
  const plan = planOpen(users);
  const roles = new Map(plan.restore.map((entry) => [entry.id, entry.role]));
  const cleared = new Set(plan.clearFlag);
  return users.map((u) => user(u.id, roles.get(u.id) ?? u.role, cleared.has(u.id) ? undefined : u.savedRole));
}

describe("planPrep", () => {
  it("locks players and trusted players, remembering their roles", () => {
    const plan = planPrep([user("p", PLAYER), user("t", TRUSTED)]);
    assert.deepEqual(plan.lock, [
      { id: "p", savedRole: PLAYER },
      { id: "t", savedRole: TRUSTED },
    ]);
  });

  it("never touches Assistant GMs or Gamemasters", () => {
    const plan = planPrep([user("a", ASSISTANT), user("g", GAMEMASTER)]);
    assert.deepEqual(plan.lock, []);
  });

  it("never touches users who were already NONE", () => {
    const plan = planPrep([user("banned", NONE)]);
    assert.deepEqual(plan.lock, []);
  });

  it("does not replace a remembered role when run twice", () => {
    const once = applyPrep([user("p", PLAYER), user("t", TRUSTED), user("g", GAMEMASTER)]);
    assert.deepEqual(planPrep(once).lock, []);
    assert.deepEqual(applyPrep(once), once);
  });

  it("locks a user created during prep when run again, leaving the others alone", () => {
    const once = applyPrep([user("p", TRUSTED)]);
    const plan = planPrep([...once, user("new", PLAYER)]);
    assert.deepEqual(plan.lock, [{ id: "new", savedRole: PLAYER }]);
  });

  it("overwrites a stale flag on a user who can currently log in", () => {
    const plan = planPrep([user("p", PLAYER, TRUSTED), user("forged", PLAYER, GAMEMASTER)]);
    assert.deepEqual(plan.lock, [
      { id: "p", savedRole: PLAYER },
      { id: "forged", savedRole: PLAYER },
    ]);
  });

  it("ignores role values it does not know", () => {
    assert.deepEqual(planPrep([user("x", 7), user("y", -1), user("z", 1.5)]).lock, []);
  });
});

describe("planOpen", () => {
  it("restores remembered roles and clears the flags", () => {
    const plan = planOpen([user("p", NONE, PLAYER), user("t", NONE, TRUSTED)]);
    assert.deepEqual(plan.restore, [
      { id: "p", role: PLAYER },
      { id: "t", role: TRUSTED },
    ]);
    assert.deepEqual(plan.clearFlag, ["p", "t"]);
    assert.deepEqual(plan.invalid, []);
  });

  it("skips users without a flag, including those created during prep", () => {
    const plan = planOpen([user("new", PLAYER), user("banned", NONE), user("g", GAMEMASTER)]);
    assert.deepEqual(plan, { restore: [], clearFlag: [], invalid: [] });
  });

  it("leaves a role the GM changed during prep and only clears the flag", () => {
    const plan = planOpen([user("promoted", ASSISTANT, PLAYER), user("unlocked", TRUSTED, PLAYER)]);
    assert.deepEqual(plan.restore, []);
    assert.deepEqual(plan.clearFlag, ["promoted", "unlocked"]);
  });

  it("never applies a flag that is not a restorable role", () => {
    const plan = planOpen([
      user("gm", NONE, GAMEMASTER),
      user("asst", NONE, ASSISTANT),
      user("none", NONE, NONE),
      user("text", NONE, "2"),
      user("obj", NONE, { role: 2 }),
    ]);
    assert.deepEqual(plan.restore, []);
    assert.deepEqual(plan.invalid, ["gm", "asst", "none", "text", "obj"]);
    assert.deepEqual(plan.clearFlag, ["gm", "asst", "none", "text", "obj"]);
  });

  it("treats a null flag as absent", () => {
    assert.deepEqual(planOpen([user("p", NONE, null)]).clearFlag, []);
  });
});

describe("prep then open", () => {
  it("returns every user to where they started", () => {
    const start = [
      user("g", GAMEMASTER),
      user("a", ASSISTANT),
      user("t", TRUSTED),
      user("p", PLAYER),
      user("banned", NONE),
    ];
    assert.deepEqual(applyOpen(applyPrep(start)), start);
  });

  it("survives prep twice, a new user, and a manual change in between", () => {
    const start = [user("g", GAMEMASTER), user("t", TRUSTED), user("p", PLAYER)];
    const prepped = applyPrep(start);
    const during = [
      ...prepped.map((u) => (u.id === "p" ? user("p", ASSISTANT, u.savedRole) : u)),
      user("new", PLAYER),
    ];
    const end = applyOpen(applyPrep(during));
    assert.deepEqual(end, [
      user("g", GAMEMASTER),
      user("t", TRUSTED),
      user("p", ASSISTANT),
      user("new", PLAYER),
    ]);
  });
});

describe("state", () => {
  it("parses known states and falls back to open", () => {
    assert.equal(parseState("prep"), "prep");
    assert.equal(parseState("open"), "open");
    assert.equal(parseState("closed"), "open");
    assert.equal(parseState(undefined), "open");
    assert.equal(parseState(true), "open");
  });

  it("builds the state file", () => {
    const file = buildStateFile("my-world", "prep", new Date("2026-12-13T01:02:03.000Z"));
    assert.deepEqual(file, {
      schema: 1,
      module: "backstage",
      world: "my-world",
      state: "prep",
      changedAt: "2026-12-13T01:02:03.000Z",
    });
  });
});
