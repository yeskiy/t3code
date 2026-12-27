import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** Waits after a failed call. After the last one, only the user or a new session starts a try. */
const RETRY_WAITS = [15_000, 60_000, 300_000];

type PerPc<A> = ReadonlyMap<EnvironmentId, A>;

export interface Sent {
  /** The registration that the PC has, or null when it has none. */
  readonly signature: string | null;
  readonly connection: number;
}

export interface PlannedCall {
  readonly environmentId: EnvironmentId;
  readonly action: "register" | "unregister";
}

export function planRegistrations(input: {
  /** The registration that each PC must have, or null when the alerts are off. */
  readonly wanted: PerPc<string> | null;
  /** The number of the open session of each PC, or null while the PC is away. */
  readonly connections: PerPc<number | null>;
  readonly sent: PerPc<Sent>;
}): ReadonlyArray<PlannedCall> {
  return [...input.connections].flatMap(([environmentId, connection]): PlannedCall[] => {
    if (connection === null) return [];
    const last = input.sent.get(environmentId);
    const signature = input.wanted?.get(environmentId);
    if (signature === undefined)
      return last?.signature === null ? [] : [{ environmentId, action: "unregister" }];
    // A new session repairs a registration that the PC lost, and it brings the present card.
    return last?.signature === signature && last.connection === connection
      ? []
      : [{ environmentId, action: "register" }];
  });
}

export type PcAlertState = "registered" | "pending" | "failed";

export interface HubAlertsState {
  readonly enabled: boolean;
  /** Firebase gave no address for this phone, so no PC can send an alert. */
  readonly noAddress: boolean;
  readonly pcs: PerPc<PcAlertState>;
}

export interface HubAlertsParts<Registration> {
  /** The saved PCs, or null while the list loads. */
  readonly pcs: () => PerPc<number | null> | null;
  readonly loadEnabled: () => Promise<boolean>;
  readonly saveEnabled: (enabled: boolean) => Promise<void>;
  /** Gives each PC its key, and makes the keys of all other PCs useless. */
  readonly prepareKeys: (ids: ReadonlyArray<EnvironmentId>) => Promise<unknown>;
  /** Rejects when Firebase gives no address. */
  readonly registrations: (
    ids: ReadonlyArray<EnvironmentId>,
  ) => Promise<PerPc<{ readonly signature: string; readonly registration: Registration }>>;
  /** Removes the keys and each notification, so no registration can show an alert. */
  readonly clear: () => Promise<void>;
  readonly register: (id: EnvironmentId, registration: Registration) => Promise<void>;
  readonly unregister: (id: EnvironmentId) => Promise<void>;
  readonly onState: (state: HubAlertsState) => void;
  readonly now: () => number;
  /** Runs a task later, and gives a function that cancels it. */
  readonly later: (milliseconds: number, task: () => void) => () => void;
}

interface Failure {
  readonly count: number;
  readonly retryAt: number;
  readonly connection: number;
}

/** Keeps the registration of this phone on each PC equal to the settings of the app. */
export function createHubAlerts<Registration>(parts: HubAlertsParts<Registration>) {
  const sent = new Map<EnvironmentId, Sent>();
  const failures = new Map<EnvironmentId, Failure>();
  const held: {
    enabled: Promise<boolean> | null;
    signedOut: boolean;
    cleared: boolean;
    addressFailures: number;
    running: Promise<void> | null;
    again: boolean;
    cancelRetry: () => void;
  } = {
    enabled: null,
    signedOut: false,
    cleared: false,
    addressFailures: 0,
    running: null,
    again: false,
    cancelRetry: () => {},
  };

  /** A failed read is not "off", because that would delete the keys. */
  const isEnabled = () => {
    held.enabled ??= parts.loadEnabled();
    held.enabled.catch(() => {
      held.enabled = null;
    });
    return held.enabled;
  };

  const nextFailure = (last: Failure | undefined, connection: number): Failure => {
    const count = last?.connection === connection ? last.count : 0;
    return {
      count: count + 1,
      retryAt: parts.now() + (RETRY_WAITS[count] ?? Number.POSITIVE_INFINITY),
      connection,
    };
  };

  const clear = async () => {
    await parts.clear();
    held.cleared = true;
    held.addressFailures = 0;
  };

  const prepare = async (ids: ReadonlyArray<EnvironmentId>) => {
    held.cleared = false;
    await parts.prepareKeys(ids);
    const registrations = await parts.registrations(ids).catch(() => null);
    held.addressFailures = registrations ? 0 : held.addressFailures + 1;
    return registrations;
  };

  const retryLater = () => {
    const times = [...failures.values()].map(({ retryAt }) => retryAt);
    const address = RETRY_WAITS[held.addressFailures - 1];
    const next = Math.min(...times, address ? parts.now() + address : Number.POSITIVE_INFINITY);
    if (Number.isFinite(next))
      held.cancelRetry = parts.later(Math.max(0, next - parts.now()), () => void sync());
  };

  const pass = async () => {
    const connections = parts.pcs();
    if (!connections) return;
    held.cancelRetry();
    [...sent.keys(), ...failures.keys()]
      .filter((id) => !connections.has(id))
      .forEach((id) => {
        sent.delete(id);
        failures.delete(id);
      });
    const ids = [...connections.keys()];
    const enabled = await isEnabled();
    const active = enabled && !held.signedOut;
    if (!active && !held.cleared) await clear();
    const wanted = active ? await prepare(ids) : null;
    const report = () =>
      parts.onState({
        enabled,
        noAddress: active && wanted === null,
        pcs: new Map(
          ids.map((id) => {
            const signature = wanted?.get(id)?.signature;
            const registered = signature !== undefined && sent.get(id)?.signature === signature;
            return [id, registered ? "registered" : failures.has(id) ? "failed" : "pending"];
          }),
        ),
      });
    report();
    if (active && !wanted) return retryLater();
    const plan = planRegistrations({
      wanted: wanted && new Map([...wanted].map(([id, { signature }]) => [id, signature])),
      connections,
      sent,
    }).filter(({ environmentId }) => {
      const failure = failures.get(environmentId);
      return (
        failure?.connection !== connections.get(environmentId) ||
        (failure?.retryAt ?? 0) <= parts.now()
      );
    });
    await Promise.all(
      plan.map(async ({ environmentId: id, action }) => {
        const connection = connections.get(id)!;
        const entry = wanted?.get(id);
        try {
          await (action === "register"
            ? parts.register(id, entry!.registration)
            : parts.unregister(id));
          sent.set(id, { signature: entry?.signature ?? null, connection });
          failures.delete(id);
        } catch {
          // The PC can have the call although its answer got lost.
          sent.delete(id);
          failures.set(id, nextFailure(failures.get(id), connection));
        }
        report();
      }),
    );
    retryLater();
  };

  const drain = async (): Promise<void> => {
    held.again = false;
    await pass().catch(() => {});
    if (held.again) await drain();
  };

  /** Runs one pass at a time. A change during a pass starts one more. */
  const sync = (): Promise<void> => {
    held.again = true;
    held.running ??= drain().finally(() => {
      held.running = null;
    });
    return held.running;
  };

  return {
    sync,
    /** Tries each failed call again now, for example when the app comes to the front. */
    resume: () => {
      failures.clear();
      return sync();
    },
    setEnabled: async (enabled: boolean) => {
      await parts.saveEnabled(enabled);
      held.enabled = Promise.resolve(enabled);
      failures.clear();
      await sync();
    },
    /** Removes the keys first, because a PC that is away cannot take the call. */
    signOut: async () => {
      held.signedOut = true;
      await clear();
      // A pass that runs now can make new keys, so the next pass clears again.
      held.cleared = false;
      await sync();
    },
    signIn: () => {
      held.signedOut = false;
      return sync();
    },
    dispose: () => held.cancelRetry(),
  };
}
