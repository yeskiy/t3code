import { ForkHistoryEditError, type ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

const LEASE = Duration.seconds(60);
const SWEEP = Duration.seconds(5);

export interface EditLease {
  readonly token: string;
  readonly threadId: ThreadId;
  readonly clientId: string;
  readonly expiresAt: DateTime.Utc;
}

type ReleaseListener = (threadId: ThreadId) => Effect.Effect<void>;

interface LeaseInput {
  readonly threadId: ThreadId;
  readonly token: string;
}

export class ForkHistoryEditLock extends Context.Service<
  ForkHistoryEditLock,
  {
    readonly isLocked: (threadId: ThreadId) => Effect.Effect<boolean>;
    readonly lockedThreadIds: Effect.Effect<ReadonlySet<ThreadId>>;
    readonly lease: (threadId: ThreadId) => Effect.Effect<EditLease | null>;
    readonly acquire: (input: {
      readonly threadId: ThreadId;
      readonly clientId: string;
    }) => Effect.Effect<EditLease>;
    readonly renew: (input: LeaseInput) => Effect.Effect<EditLease, ForkHistoryEditError>;
    readonly check: (input: LeaseInput) => Effect.Effect<EditLease, ForkHistoryEditError>;
    readonly release: (input: LeaseInput) => Effect.Effect<void, ForkHistoryEditError>;
    readonly onRelease: (listener: ReleaseListener) => Effect.Effect<void>;
  }
>()("t3/fork/historyEdit/lock/ForkHistoryEditLock") {}

const notInEditMode = () =>
  new ForkHistoryEditError({
    code: "notInEditMode",
    detail: "The edit mode ended or another window took it. Open the editor again.",
  });

const isLive = (lease: EditLease, now: DateTime.Utc): boolean =>
  DateTime.isLessThan(now, lease.expiresAt);

const make = Effect.gen(function* () {
  const leases = yield* Ref.make<ReadonlyMap<ThreadId, EditLease>>(new Map());
  const listeners = yield* Ref.make<ReadonlyArray<ReleaseListener>>([]);

  const store = (lease: EditLease) =>
    Ref.update(leases, (current) => new Map([...current, [lease.threadId, lease]]));

  const liveLeases = Effect.fn("ForkHistoryEditLock.liveLeases")(function* () {
    const now = yield* DateTime.now;
    return [...(yield* Ref.get(leases)).values()].filter((lease) => isLive(lease, now));
  });

  const lease = Effect.fn("ForkHistoryEditLock.lease")(function* (threadId: ThreadId) {
    return (yield* liveLeases()).find((candidate) => candidate.threadId === threadId) ?? null;
  });

  const notify = Effect.fn("ForkHistoryEditLock.notify")(function* (
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    const all = yield* Ref.get(listeners);
    yield* Effect.forEach(
      threadIds,
      (threadId) => Effect.forEach(all, (listen) => listen(threadId)),
      {
        discard: true,
      },
    );
  });

  const check = Effect.fn("ForkHistoryEditLock.check")(function* (input: LeaseInput) {
    const current = yield* lease(input.threadId);
    return current !== null && current.token === input.token ? current : yield* notInEditMode();
  });

  const sweep = Effect.fn("ForkHistoryEditLock.sweep")(function* () {
    const now = yield* DateTime.now;
    const expired = [...(yield* Ref.get(leases)).values()]
      .filter((candidate) => !isLive(candidate, now))
      .map((candidate) => candidate.threadId);
    if (expired.length === 0) return;
    yield* Ref.update(
      leases,
      (current) => new Map([...current].filter(([id]) => !expired.includes(id))),
    );
    yield* Effect.logInfo("fork.history-edit.lease-expired", { threadIds: expired });
    yield* notify(expired);
  });

  yield* Effect.forkScoped(Effect.repeat(sweep(), Schedule.spaced(SWEEP)));

  return ForkHistoryEditLock.of({
    isLocked: Effect.fn("ForkHistoryEditLock.isLocked")(function* (threadId: ThreadId) {
      return (yield* lease(threadId)) !== null;
    }),
    lockedThreadIds: Effect.map(
      Effect.suspend(() => liveLeases()),
      (live) => new Set(live.map((candidate) => candidate.threadId)),
    ),
    lease,
    acquire: Effect.fn("ForkHistoryEditLock.acquire")(function* (input) {
      const acquired: EditLease = {
        token: SecureRandom.uuidV4Unsafe(),
        threadId: input.threadId,
        clientId: input.clientId,
        expiresAt: DateTime.addDuration(yield* DateTime.now, LEASE),
      };
      yield* store(acquired);
      return acquired;
    }),
    renew: Effect.fn("ForkHistoryEditLock.renew")(function* (input) {
      const current = yield* check(input);
      const renewed = { ...current, expiresAt: DateTime.addDuration(yield* DateTime.now, LEASE) };
      yield* store(renewed);
      return renewed;
    }),
    check,
    release: Effect.fn("ForkHistoryEditLock.release")(function* (input) {
      yield* check(input);
      yield* Ref.update(
        leases,
        (current) => new Map([...current].filter(([id]) => id !== input.threadId)),
      );
      yield* notify([input.threadId]);
    }),
    onRelease: Effect.fn("ForkHistoryEditLock.onRelease")(function* (listener: ReleaseListener) {
      yield* Ref.update(listeners, (current) => [...current, listener]);
    }),
  });
});

export const layer = Layer.effect(ForkHistoryEditLock, make);
