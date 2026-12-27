import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createHubAlerts,
  type HubAlertsState,
  planRegistrations,
  type Sent,
} from "./createHubAlerts";

const A = EnvironmentId.make("env-a");
const B = EnvironmentId.make("env-b");

describe("planRegistrations", () => {
  const plan = (input: {
    readonly wanted?: Record<string, string> | null;
    readonly connections: Record<string, number | null>;
    readonly sent?: Record<string, Sent>;
  }) =>
    planRegistrations({
      wanted: input.wanted
        ? new Map(Object.entries(input.wanted) as [EnvironmentId, string][])
        : null,
      connections: new Map(Object.entries(input.connections) as [EnvironmentId, number | null][]),
      sent: new Map(Object.entries(input.sent ?? {}) as [EnvironmentId, Sent][]),
    }).map(({ environmentId, action }) => `${action} ${environmentId}`);

  it.each([
    ["a new PC", { wanted: { [A]: "1" }, connections: { [A]: 1 } }, ["register env-a"]],
    [
      "the same session",
      {
        wanted: { [A]: "1" },
        connections: { [A]: 1 },
        sent: { [A]: { signature: "1", connection: 1 } },
      },
      [],
    ],
    [
      "a new session",
      {
        wanted: { [A]: "1" },
        connections: { [A]: 2 },
        sent: { [A]: { signature: "1", connection: 1 } },
      },
      ["register env-a"],
    ],
    [
      "a new Firebase address",
      {
        wanted: { [A]: "2", [B]: "2" },
        connections: { [A]: 1, [B]: 1 },
        sent: { [A]: { signature: "1", connection: 1 }, [B]: { signature: "1", connection: 1 } },
      },
      ["register env-a", "register env-b"],
    ],
    ["alerts off", { connections: { [A]: 1 } }, ["unregister env-a"]],
    [
      "alerts off again",
      { connections: { [A]: 2 }, sent: { [A]: { signature: null, connection: 1 } } },
      [],
    ],
    ["a PC that is away", { wanted: { [A]: "1" }, connections: { [A]: null } }, []],
    ["alerts off while the PC is away", { connections: { [A]: null } }, []],
  ])("handles %s", (_name, input, expected) => expect(plan(input)).toEqual(expected));
});

/** The parts of the phone and its PCs. Each call goes to `calls`. */
function phone(options: { readonly enabled?: boolean } = {}) {
  const calls: string[] = [];
  const world = {
    now: 0,
    pcs: new Map<EnvironmentId, number | null>([[A, 1]]) as Map<
      EnvironmentId,
      number | null
    > | null,
    enabled: options.enabled ?? true,
    token: "t1" as string | null,
    keys: 0,
    keysReady: Promise.resolve(),
    answer: Promise.resolve(),
    fails: false,
    unreadable: false,
    state: null as HubAlertsState | null,
    timer: null as { readonly at: number; readonly task: () => void } | null,
  };
  const alerts = createHubAlerts<string>({
    pcs: () => world.pcs,
    loadEnabled: async () => {
      if (world.unreadable) throw new Error("no storage");
      return world.enabled;
    },
    saveEnabled: async (enabled) => void (world.enabled = enabled),
    prepareKeys: async (ids) => {
      calls.push(`keys ${ids.join(",")}`);
      await world.keysReady;
      world.keys ||= 1;
    },
    registrations: async (ids) => {
      if (!world.token) throw new Error("no address");
      return new Map(
        ids.map((id) => [id, { signature: world.token!, registration: world.token! }]),
      );
    },
    clear: async () => {
      calls.push("clear");
      world.keys = 0;
    },
    register: async (id, token) => {
      calls.push(`register ${id} ${token}`);
      await world.answer;
      if (world.fails) throw new Error("no answer");
    },
    unregister: async (id) => void calls.push(`unregister ${id}`),
    onState: (state) => void (world.state = state),
    now: () => world.now,
    later: (milliseconds, task) => {
      world.timer = { at: world.now + milliseconds, task };
      return () => void (world.timer = null);
    },
  });
  const take = () => calls.splice(0).filter((call) => !call.startsWith("keys"));
  /** Runs the waiting task at its time. */
  const runTimer = async () => {
    const { at, task } = world.timer!;
    const waited = at - world.now;
    world.now = at;
    task();
    await alerts.sync();
    return waited;
  };
  return { alerts, calls, take, runTimer, world };
}

const register = `register ${A} t1`;

describe("createHubAlerts", () => {
  it("changes no key before the list of PCs is there", async () => {
    const { alerts, calls, world } = phone();
    world.pcs = null;
    await alerts.sync();
    expect(calls).toEqual([]);
  });

  it("keeps the keys when the phone cannot read the switch", async () => {
    const { alerts, calls, world } = phone();
    world.unreadable = true;
    await alerts.sync();
    expect(calls).toEqual([]);
    world.unreadable = false;
    await alerts.sync();
    expect(calls).toContain(register);
  });

  it("registers a PC when it connects, and again in its next session", async () => {
    const { alerts, take, world } = phone();
    world.pcs = new Map([[A, null]]);
    await alerts.sync();
    expect(take()).toEqual([]);
    expect(world.state?.pcs.get(A)).toBe("pending");
    world.pcs = new Map([[A, 1]]);
    await alerts.sync();
    await alerts.sync();
    expect(take()).toEqual([register]);
    expect(world.state?.pcs.get(A)).toBe("registered");
    world.pcs = new Map([[A, null]]);
    await alerts.sync();
    expect(world.state?.pcs.get(A)).toBe("registered");
    world.pcs = new Map([[A, 2]]);
    await alerts.sync();
    expect(take()).toEqual([register]);
  });

  it("gives the native code the PCs that are left", async () => {
    const { alerts, calls, world } = phone();
    world.pcs = new Map([
      [A, null],
      [B, null],
    ]);
    await alerts.sync();
    world.pcs = new Map([[B, null]]);
    await alerts.sync();
    expect(calls).toEqual([`keys ${A},${B}`, `keys ${B}`]);
  });

  it("removes the keys before it calls a PC when the user turns the alerts off", async () => {
    const { alerts, take, world } = phone();
    world.pcs = new Map([
      [A, 1],
      [B, null],
    ]);
    await alerts.sync();
    take();
    await alerts.setEnabled(false);
    expect(take()).toEqual(["clear", `unregister ${A}`]);
    expect(world.state).toMatchObject({ enabled: false });
    world.pcs = new Map([
      [A, 1],
      [B, 1],
    ]);
    await alerts.sync();
    expect(take()).toEqual([`unregister ${B}`]);
    await alerts.setEnabled(true);
    expect(take()).toEqual([register, `register ${B} t1`]);
  });

  it("ends a registration that runs during the sign-out, and registers after the sign-in", async () => {
    const { alerts, calls, take, world } = phone();
    const wait = Promise.withResolvers<void>();
    world.keysReady = wait.promise;
    const running = alerts.sync();
    await vi.waitFor(() => expect(calls).toEqual([`keys ${A}`]));
    const signOut = alerts.signOut();
    wait.resolve();
    await Promise.all([running, signOut]);
    expect(world.keys).toBe(0);
    expect(take().at(-1)).toBe(`unregister ${A}`);
    await alerts.sync();
    expect(world.keys).toBe(0);
    await alerts.signIn();
    expect(take()).toEqual([register]);
    expect(world.keys).toBe(1);
  });

  it("removes the keys at the sign-out while a PC does not answer", async () => {
    const { alerts, calls, world } = phone();
    world.answer = new Promise(() => {});
    void alerts.sync();
    await vi.waitFor(() => expect(calls).toContain(register));
    void alerts.signOut();
    await vi.waitFor(() => expect(world.keys).toBe(0));
  });

  it("tries a failed call again after 15 seconds, 1 minute, and 5 minutes", async () => {
    const { alerts, runTimer, take, world } = phone();
    world.fails = true;
    await alerts.sync();
    await alerts.sync();
    expect(take()).toEqual([register]);
    expect(world.state?.pcs.get(A)).toBe("failed");
    expect([await runTimer(), await runTimer(), await runTimer()]).toEqual([
      15_000, 60_000, 300_000,
    ]);
    expect(take()).toHaveLength(3);
    expect(world.timer).toBeNull();
    world.fails = false;
    await alerts.resume();
    expect(take()).toEqual([register]);
    expect(world.state?.pcs.get(A)).toBe("registered");
  });

  it("waits for an address of Firebase", async () => {
    const { alerts, runTimer, take, world } = phone();
    world.token = null;
    await alerts.sync();
    expect(world.state?.noAddress).toBe(true);
    expect(take()).toEqual([]);
    world.token = "t1";
    expect(await runTimer()).toBe(15_000);
    expect(take()).toEqual([register]);
    expect(world.state?.noAddress).toBe(false);
  });
});
