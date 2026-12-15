import { ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { ForkHistoryEditLock, layer } from "./ForkHistoryEditLock.ts";

const threadId = ThreadId.make("thread:history-edit-lock");

describe("ForkHistoryEditLock", () => {
  it.effect("locks the thread on acquire", () =>
    Effect.gen(function* () {
      const lock = yield* ForkHistoryEditLock;
      assert.isFalse(yield* lock.isLocked(threadId));
      yield* lock.acquire({ threadId, clientId: "client:a" });
      assert.isTrue(yield* lock.isLocked(threadId));
      assert.deepStrictEqual([...(yield* lock.lockedThreadIds)], [threadId]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses a renew with a wrong token", () =>
    Effect.gen(function* () {
      const lock = yield* ForkHistoryEditLock;
      yield* lock.acquire({ threadId, clientId: "client:a" });
      const error = yield* Effect.flip(lock.renew({ threadId, token: "wrong" }));
      assert.strictEqual(error.code, "notInEditMode");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("ends an unrenewed lease after 60 seconds and notifies once", () =>
    Effect.gen(function* () {
      const lock = yield* ForkHistoryEditLock;
      const released = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
      yield* lock.onRelease((id) => Ref.update(released, (all) => [...all, id]));
      yield* lock.acquire({ threadId, clientId: "client:a" });
      yield* TestClock.adjust("61 seconds");
      assert.isFalse(yield* lock.isLocked(threadId));
      assert.deepStrictEqual(yield* Ref.get(released), [threadId]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps a lease that renews at 50 seconds", () =>
    Effect.gen(function* () {
      const lock = yield* ForkHistoryEditLock;
      const lease = yield* lock.acquire({ threadId, clientId: "client:a" });
      yield* TestClock.adjust("50 seconds");
      yield* lock.renew({ threadId, token: lease.token });
      yield* TestClock.adjust("11 seconds");
      assert.isTrue(yield* lock.isLocked(threadId));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("releases with the token and notifies the listeners", () =>
    Effect.gen(function* () {
      const lock = yield* ForkHistoryEditLock;
      const released = yield* Ref.make(0);
      yield* lock.onRelease(() => Ref.update(released, (n) => n + 1));
      const lease = yield* lock.acquire({ threadId, clientId: "client:a" });
      const wrong = yield* Effect.flip(lock.release({ threadId, token: "wrong" }));
      assert.strictEqual(wrong.code, "notInEditMode");
      yield* lock.release({ threadId, token: lease.token });
      assert.isFalse(yield* lock.isLocked(threadId));
      assert.strictEqual(yield* Ref.get(released), 1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("gives a new token to a second client and ends the first lease", () =>
    Effect.gen(function* () {
      const lock = yield* ForkHistoryEditLock;
      const first = yield* lock.acquire({ threadId, clientId: "client:a" });
      const second = yield* lock.acquire({ threadId, clientId: "client:b" });
      assert.notStrictEqual(first.token, second.token);
      const error = yield* Effect.flip(lock.check({ threadId, token: first.token }));
      assert.strictEqual(error.code, "notInEditMode");
    }).pipe(Effect.provide(layer)),
  );
});
