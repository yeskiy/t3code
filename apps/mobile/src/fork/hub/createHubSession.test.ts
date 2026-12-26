import { expect, it, vi } from "vite-plus/test";

import { createHubSession, hubSessionAction, type HubSessionState } from "./createHubSession";
import { HubAuthError, type HubSession } from "./hubAuth";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2027-01-10T00:00:00Z");

const answer = (session: string, left = 30 * DAY, from = NOW): HubSession => ({
  session,
  expiresAt: new Date(from + left).toISOString(),
});

function phone(saved?: string) {
  const files = new Map(saved === undefined ? [] : [["t3fork.hub.session", saved]]);
  const clock = { now: NOW };
  const states: HubSessionState[] = [];
  const renewals: Array<PromiseWithResolvers<HubSession>> = [];
  const store = {
    getItemAsync: vi.fn(async (name: string) => files.get(name) ?? null),
    setItemAsync: vi.fn(async (name: string, value: string) => void files.set(name, value)),
    deleteItemAsync: vi.fn(async (name: string) => void files.delete(name)),
  };
  const session = createHubSession({
    store,
    renew: () => {
      const renewal = Promise.withResolvers<HubSession>();
      renewals.push(renewal);
      return renewal.promise;
    },
    now: () => clock.now,
    onState: (state) => void states.push(state),
  });
  return { files, clock, states, renewals, store, session };
}

/** A phone with the session "old", which is due for a renewal. */
async function duePhone() {
  const app = phone();
  await app.session.save(answer("old"));
  app.clock.now += 16 * DAY;
  expect(await app.session.token()).toBe("old");
  expect(app.renewals).toHaveLength(1);
  return app;
}

it.each([
  [30 * DAY, 2 * HOUR, "valid"],
  [15 * DAY, 2 * HOUR, "valid"],
  [15 * DAY - 1, 2 * HOUR, "renew"],
  [-1, 2 * HOUR, "renew"],
  // The renewal cannot go past 180 days, so a new session can also be near its end.
  [DAY, HOUR - 1, "valid"],
  // A clock that is late sees a long rest, but the session is old.
  [60 * DAY, 15 * DAY, "renew"],
  // The clock went back.
  [60 * DAY, -1, "renew"],
])("with %i ms left and an age of %i ms the session is %s", (left, age, action) => {
  const saved = { expiresAt: new Date(NOW + left).toISOString(), savedAt: NOW - age };
  expect(hubSessionAction(NOW, saved)).toBe(action);
});

it("reads the saved session once, and a damaged one means signed out", async () => {
  const first = phone();
  await first.session.save(answer("s"));
  const restarted = phone(first.files.get("t3fork.hub.session"));
  expect(await Promise.all([restarted.session.token(), restarted.session.token()])).toEqual([
    "s",
    "s",
  ]);
  expect(restarted.store.getItemAsync).toHaveBeenCalledTimes(1);
  expect(restarted.states.at(-1)).toBe("signed-in");
  const damaged = phone("{");
  expect(await damaged.session.token()).toBeNull();
  expect(damaged.states).toEqual(["signed-out"]);
});

it("tries the storage again after it failed", async () => {
  const app = phone(JSON.stringify({ ...answer("s"), savedAt: NOW }));
  app.store.getItemAsync.mockRejectedValueOnce(new Error("locked"));
  expect(await app.session.token()).toBeNull();
  expect(await app.session.token()).toBe("s");
});

it("renews once for calls at the same time, and gives the old session meanwhile", async () => {
  const app = await duePhone();
  expect(await app.session.token()).toBe("old");
  expect(app.renewals).toHaveLength(1);
  app.renewals[0]!.resolve(answer("new", 30 * DAY, app.clock.now));
  await vi.waitFor(async () => expect(await app.session.token()).toBe("new"));
  expect(app.renewals).toHaveLength(1);
  expect(app.files.get("t3fork.hub.session")).toContain('"new"');
});

it("does not sign out for a wrong clock", async () => {
  const app = phone();
  await app.session.save(answer("s"));
  app.clock.now += 400 * DAY;
  expect(await app.session.token()).toBe("s");
  app.renewals[0]!.resolve(answer("s2"));
  await vi.waitFor(async () => expect(await app.session.token()).toBe("s2"));
  // The new session looks expired too, and one renewal in an hour is enough.
  expect(app.renewals).toHaveLength(1);
  expect(app.states).not.toContain("signed-out");
});

it.each([
  ["refused", null, "signed-out"],
  ["unreachable", "old", "signed-in"],
  ["busy", "old", "signed-in"],
] as const)("after the renewal failure %s the session is %s", async (failure, session, state) => {
  const app = await duePhone();
  app.renewals[0]!.reject(new HubAuthError(failure));
  await vi.waitFor(() => expect(app.states.at(-1)).toBe(state));
  expect(app.files.has("t3fork.hub.session")).toBe(session !== null);
  expect(await app.session.token()).toBe(session);
});

it("saves nothing when a renewal ends after a sign-out", async () => {
  const app = await duePhone();
  await app.session.clear();
  app.renewals[0]!.resolve(answer("new"));
  await app.session.refused("other");
  expect(await app.session.token()).toBeNull();
  expect(app.files.size).toBe(0);
});

it("keeps a new sign-in when the renewal of the old session is refused", async () => {
  const app = await duePhone();
  await app.session.save(answer("fresh"));
  app.renewals[0]!.reject(new HubAuthError("refused"));
  expect(await app.session.refused("old")).toBe("fresh");
  expect(app.files.get("t3fork.hub.session")).toContain('"fresh"');
});

it("waits for a running renewal when a socket closes with 4401", async () => {
  const app = await duePhone();
  const newer = app.session.refused("old");
  app.renewals[0]!.resolve(answer("new", 30 * DAY, app.clock.now));
  expect(await newer).toBe("new");
  expect(app.states).not.toContain("signed-out");
});

it("deletes only the session that the hub refused", async () => {
  const app = phone();
  await app.session.save(answer("s"));
  expect(await app.session.refused("older")).toBe("s");
  expect(await app.session.refused("s")).toBeNull();
  expect(app.files.size).toBe(0);
  expect(app.states.at(-1)).toBe("signed-out");
});

it("reports a sign-in that the phone cannot save, and a sign-out that it cannot finish", async () => {
  const app = phone();
  app.store.setItemAsync.mockRejectedValueOnce(new Error("full"));
  await expect(app.session.save(answer("s"))).rejects.toMatchObject({ failure: "storage" });
  expect(await app.session.token()).toBeNull();
  await app.session.save(answer("s"));
  app.store.deleteItemAsync.mockRejectedValueOnce(new Error("locked"));
  await expect(app.session.clear()).rejects.toThrow("locked");
  expect(await app.session.token()).toBeNull();
});
