import {
  type ForkHistoryBackup,
  ForkHistoryEditError,
  type ForkHistoryEnterInput,
  type ForkHistoryEnterResult,
  type ForkHistoryEntryTextInput,
  type ForkHistoryLeaseInput,
  type ForkHistoryRestoreInput,
  type ForkHistorySaveInput,
  type ForkHistorySaveResult,
  type ForkHistorySnapshot,
  type ForkHistoryStatus,
  type ForkHistoryStatusInput,
  type ForkHistoryValidateInput,
  type ForkHistoryValidation,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ThreadCommandExecutor } from "../../orchestration-v2/ThreadCommandExecutor.ts";
import { commonChecks } from "./core/commonChecks.ts";
import { expandDeleteGroups } from "./core/entries.ts";
import { checkStopped } from "./lock/entryCheck.ts";
import { ForkHistoryEditLock } from "./lock/ForkHistoryEditLock.ts";
import {
  expectedOf,
  type HistoryOp,
  sameExpected,
  type Loaded,
  type NativeContext,
  type NativeHistoryAdapter,
  type WriteResult,
} from "./native/NativeHistoryAdapter.ts";
import { NativeHistoryAdapters, providerLabel, unsupportedReason } from "./native/registry.ts";
import { planProjectionEvents } from "./projectionPatch.ts";
import { ForkHistorySessions } from "./sessions.ts";

export class ForkHistoryEdit extends Context.Service<
  ForkHistoryEdit,
  {
    readonly status: (
      input: ForkHistoryStatusInput,
    ) => Effect.Effect<ForkHistoryStatus, ForkHistoryEditError>;
    readonly enter: (
      input: ForkHistoryEnterInput & { readonly clientId: string },
    ) => Effect.Effect<ForkHistoryEnterResult, ForkHistoryEditError>;
    readonly heartbeat: (
      input: ForkHistoryLeaseInput,
    ) => Effect.Effect<{ readonly expiresAt: string }, ForkHistoryEditError>;
    readonly leave: (input: ForkHistoryLeaseInput) => Effect.Effect<void, ForkHistoryEditError>;
    readonly load: (
      input: ForkHistoryLeaseInput,
    ) => Effect.Effect<ForkHistorySnapshot, ForkHistoryEditError>;
    readonly entryText: (
      input: ForkHistoryEntryTextInput,
    ) => Effect.Effect<string, ForkHistoryEditError>;
    readonly validate: (
      input: ForkHistoryValidateInput,
    ) => Effect.Effect<ForkHistoryValidation, ForkHistoryEditError>;
    readonly save: (
      input: ForkHistorySaveInput,
    ) => Effect.Effect<ForkHistorySaveResult, ForkHistoryEditError>;
    readonly backups: (
      input: ForkHistoryLeaseInput,
    ) => Effect.Effect<ReadonlyArray<ForkHistoryBackup>, ForkHistoryEditError>;
    readonly restore: (
      input: ForkHistoryRestoreInput,
    ) => Effect.Effect<ForkHistorySaveResult, ForkHistoryEditError>;
  }
>()("t3/fork/historyEdit/ForkHistoryEdit") {}

const RECORD_FIELDS = [
  "turnItems",
  "messages",
  "runs",
  "providerThreads",
  "providerTurns",
] as const;

const fail = (code: ForkHistoryEditError["code"], detail: string, extra: object = {}) =>
  new ForkHistoryEditError({ code, detail, ...extra });

const pickProviderThread = (
  activeId: OrchestrationV2ProviderThread["id"] | null,
  providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>,
): OrchestrationV2ProviderThread | undefined =>
  providerThreads.find((candidate) => candidate.id === activeId) ??
  providerThreads.toSorted(
    (a, b) =>
      (b.lastRunOrdinal ?? 0) - (a.lastRunOrdinal ?? 0) ||
      DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt),
  )[0];

// Ids of the entries that the ops touch, delete groups included.
const touchedIds = (loaded: Loaded<unknown>, ops: ReadonlyArray<HistoryOp>) =>
  expandDeleteGroups(
    loaded.snapshot.entries,
    ops.flatMap((op) => (op.kind === "delete" ? op.ids : [op.id])),
  );

const make = Effect.gen(function* () {
  const lock = yield* ForkHistoryEditLock;
  const projections = yield* ProjectionStoreV2;
  const eventSink = yield* EventSinkV2;
  const threadDispatch = yield* ThreadCommandExecutor;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const adapters = yield* NativeHistoryAdapters;
  const sessions = yield* ForkHistorySessions;
  const sql = yield* SqlClient.SqlClient;

  const readRecords = (threadId: ThreadId) =>
    projections.getThreadRecords(threadId, RECORD_FIELDS).pipe(Effect.orDie);

  const resolve = Effect.fn("ForkHistoryEdit.resolve")(function* (threadId: ThreadId) {
    const records = yield* readRecords(threadId);
    const providerThread = pickProviderThread(
      records.thread.activeProviderThreadId,
      records.providerThreads.filter((candidate) => candidate.appThreadId === threadId),
    );
    if (providerThread === undefined) {
      return yield* fail("noHistory", "The thread has no provider history yet.");
    }
    const ctx: NativeContext = {
      threadId,
      providerThread,
      instanceId: providerThread.providerInstanceId,
      turnItems: records.turnItems,
      providerTurns: records.providerTurns,
    };
    return { records, providerThread, ctx, adapter: adapters.forDriver(providerThread.driver) };
  });

  const resolveSupported = Effect.fn("ForkHistoryEdit.resolveSupported")(function* (
    threadId: ThreadId,
  ) {
    const target = yield* resolve(threadId);
    if (target.adapter === undefined) {
      return yield* fail("unsupported", unsupportedReason(target.providerThread.driver));
    }
    const adapter = target.adapter;
    const support = yield* adapter.use((native) => native.support(target.ctx));
    if (support.level === "none") return yield* fail("unsupported", support.reason);
    return { ...target, adapter };
  });

  const blockReasons = Effect.fn("ForkHistoryEdit.blockReasons")(function* (
    threadId: ThreadId,
    target: { readonly records: { readonly runs: ReadonlyArray<OrchestrationV2Run> } },
    providerThread: OrchestrationV2ProviderThread,
  ) {
    const shell = yield* projections.getThreadShell(threadId).pipe(Effect.orDie);
    if (shell === null) return yield* fail("noHistory", "The thread does not exist.");
    return checkStopped({
      shell,
      runs: target.records.runs,
      liveBackgroundWork: yield* sessions.liveBackgroundWork(providerThread),
    });
  });

  const freshLoad = <S>(adapter: NativeHistoryAdapter<S>, ctx: NativeContext, baseKey: string) =>
    adapter.load(ctx).pipe(
      Effect.filterOrFail(
        (loaded) => loaded.snapshot.baseKey === baseKey,
        () => fail("stale", "The history changed after it was loaded. Reload it and try again."),
      ),
    );

  const draftOf = Effect.fn("ForkHistoryEdit.draftOf")(function* <S>(
    adapter: NativeHistoryAdapter<S>,
    loaded: Loaded<S>,
    ops: ReadonlyArray<HistoryOp>,
  ) {
    const applied = adapter.apply(loaded, ops);
    if (Result.isFailure(applied)) return yield* applied.failure;
    const draft = applied.success;
    const own = adapter.validate(loaded, draft);
    return {
      draft,
      validation: {
        errors: [...commonChecks(loaded.snapshot.entries, draft.expected), ...own.errors],
        warnings: own.warnings,
      },
    };
  });

  const writeEvents = Effect.fn("ForkHistoryEdit.writeEvents")(function* (
    threadId: ThreadId,
    providerThread: OrchestrationV2ProviderThread,
    written: WriteResult,
  ) {
    const records = yield* readRecords(threadId);
    const now = yield* DateTime.now;
    const drafts = planProjectionEvents({
      threadId,
      patch: written.projection,
      records,
      providerThread,
      now,
    });
    const events = yield* Effect.forEach(drafts, (draft) =>
      Effect.map(ids.allocate.event({ threadId }).pipe(Effect.orDie), draft),
    );
    yield* sql
      .withTransaction(eventSink.write({ events }))
      .pipe(
        Effect.mapError(() =>
          fail(
            "writeFailed",
            `The history is saved, but the timeline update failed. Restore backup ${written.backup.id} to undo it.`,
            { backup: written.backup.id },
          ),
        ),
      );
  });

  const queuedCount = (threadId: ThreadId) =>
    Effect.map(
      readRecords(threadId),
      (records) =>
        records.runs.filter((run) => run.status === "queued" && run.queueHeld !== true).length,
    );

  // Leaves edit mode. The release starts the queue, so the queued count is what starts.
  const leaveAfterSave = Effect.fn("ForkHistoryEdit.leaveAfterSave")(function* (
    input: ForkHistoryLeaseInput,
  ) {
    const heldStarted = yield* queuedCount(input.threadId);
    yield* lock.release(input);
    return heldStarted;
  });

  return ForkHistoryEdit.of({
    status: Effect.fn("ForkHistoryEdit.status")(function* (input) {
      const target = yield* resolve(input.threadId);
      const label = providerLabel(target.providerThread.driver);
      if (target.adapter === undefined) {
        return {
          state: "unsupported" as const,
          providerLabel: label,
          reason: unsupportedReason(target.providerThread.driver),
        };
      }
      const support = yield* target.adapter.use((native) => native.support(target.ctx));
      if (support.level === "none") {
        return { state: "unsupported" as const, providerLabel: label, reason: support.reason };
      }
      const lease = yield* lock.lease(input.threadId);
      if (lease !== null) {
        return {
          state: "editing" as const,
          providerLabel: label,
          mine: lease.token === input.token,
          expiresAt: DateTime.formatIso(lease.expiresAt),
          held: target.records.runs.filter((run) => run.status === "queued").length,
        };
      }
      const reasons = yield* blockReasons(input.threadId, target, target.providerThread);
      return reasons.length > 0
        ? { state: "blocked" as const, providerLabel: label, reasons }
        : { state: "available" as const, providerLabel: label };
    }),

    enter: Effect.fn("ForkHistoryEdit.enter")(function* (input) {
      const entered = yield* threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const target = yield* resolveSupported(input.threadId);
          const reasons = yield* blockReasons(input.threadId, target, target.providerThread);
          if (reasons.length > 0) {
            return yield* fail("blocked", "The thread is not stopped.", { reasons });
          }
          const lease = yield* lock.acquire({ threadId: input.threadId, clientId: input.clientId });
          const released = yield* sessions.release({
            providerThread: target.providerThread,
            throughRunOrdinal: Math.max(0, ...target.records.runs.map((run) => run.ordinal)),
          });
          return { target, lease, released };
        }),
      );
      const leaseInput = { threadId: input.threadId, token: entered.lease.token };
      if (!entered.released) {
        yield* lock.release(leaseInput).pipe(Effect.ignore);
        return yield* fail("providerBusy", "The provider process is still busy. Try again.", {
          reasons: [{ code: "providerBusy", detail: "The provider process is still busy." }],
        });
      }
      const snapshot = yield* entered.target.adapter
        .use((native) => Effect.map(native.load(entered.target.ctx), (loaded) => loaded.snapshot))
        .pipe(Effect.tapError(() => lock.release(leaseInput).pipe(Effect.ignore)));
      return {
        token: entered.lease.token,
        expiresAt: DateTime.formatIso(entered.lease.expiresAt),
        snapshot,
      };
    }),

    heartbeat: Effect.fn("ForkHistoryEdit.heartbeat")(function* (input) {
      const lease = yield* lock.renew(input);
      return { expiresAt: DateTime.formatIso(lease.expiresAt) };
    }),

    leave: Effect.fn("ForkHistoryEdit.leave")(function* (input) {
      yield* lock.release(input);
    }),

    load: Effect.fn("ForkHistoryEdit.load")(function* (input) {
      yield* lock.check(input);
      const target = yield* resolveSupported(input.threadId);
      return yield* target.adapter.use((native) =>
        Effect.map(native.load(target.ctx), (loaded) => loaded.snapshot),
      );
    }),

    entryText: Effect.fn("ForkHistoryEdit.entryText")(function* (input) {
      yield* lock.check(input);
      const target = yield* resolveSupported(input.threadId);
      return yield* target.adapter.use((native) =>
        Effect.flatMap(freshLoad(native, target.ctx, input.baseKey), (loaded) =>
          native.fullText(loaded, input.id, input.part),
        ),
      );
    }),

    validate: Effect.fn("ForkHistoryEdit.validate")(function* (input) {
      yield* lock.check(input);
      const target = yield* resolveSupported(input.threadId);
      return yield* target.adapter.use((native) =>
        Effect.gen(function* () {
          const loaded = yield* freshLoad(native, target.ctx, input.baseKey);
          return (yield* draftOf(native, loaded, input.ops)).validation;
        }),
      );
    }),

    save: Effect.fn("ForkHistoryEdit.save")(function* (input) {
      yield* lock.check(input);
      const saved = yield* threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const target = yield* resolveSupported(input.threadId);
          return yield* target.adapter.use((native) =>
            Effect.gen(function* () {
              const loaded = yield* freshLoad(native, target.ctx, input.baseKey);
              const { draft, validation } = yield* draftOf(native, loaded, input.ops);
              if (validation.errors.length > 0) {
                return yield* fail("invalid", "The edit breaks the history rules.", {
                  issues: validation.errors,
                });
              }
              const written = yield* native.write(target.ctx, loaded, draft);
              const reread = yield* native.load(target.ctx).pipe(Effect.option);
              const matches =
                reread._tag === "Some" &&
                sameExpected(expectedOf(reread.value.snapshot.entries), draft.expected);
              if (!matches) {
                yield* native.restore(target.ctx, written.backup).pipe(Effect.ignore);
                return yield* fail(
                  "verifyFailed",
                  `The saved history did not read back as expected. Backup ${written.backup.id} was restored.`,
                  { backup: written.backup.id },
                );
              }
              yield* writeEvents(input.threadId, target.providerThread, written);
              const touched = touchedIds(loaded, input.ops);
              return {
                written,
                unlinkedCount: loaded.snapshot.entries.filter(
                  (entry) => touched.has(entry.id) && entry.t3ItemIds.length === 0,
                ).length,
              };
            }),
          );
        }),
      );
      const heldStarted = yield* leaveAfterSave(input);
      yield* Effect.logInfo("fork.history-edit.saved", {
        threadId: input.threadId,
        backup: saved.written.backup.id,
      });
      return {
        savedAt: DateTime.formatIso(yield* DateTime.now),
        backupId: saved.written.backup.id,
        hiddenCount: saved.written.projection.hiddenItemIds.length,
        editedCount: saved.written.projection.textUpdates.length,
        unlinkedCount: saved.unlinkedCount,
        heldStarted,
      };
    }),

    backups: Effect.fn("ForkHistoryEdit.backups")(function* (input) {
      yield* lock.check(input);
      const target = yield* resolveSupported(input.threadId);
      return yield* target.adapter.use((native) => native.backups(target.ctx));
    }),

    restore: Effect.fn("ForkHistoryEdit.restore")(function* (input) {
      yield* lock.check(input);
      const written = yield* threadDispatch.withLock(
        input.threadId,
        Effect.gen(function* () {
          const target = yield* resolveSupported(input.threadId);
          return yield* target.adapter.use((native) =>
            Effect.gen(function* () {
              const backup = (yield* native.backups(target.ctx)).find(
                (candidate) => candidate.id === input.backupId,
              );
              if (backup === undefined) {
                return yield* fail("badBackup", "No backup with this name exists for this thread.");
              }
              const result = yield* native.restore(target.ctx, backup);
              yield* writeEvents(input.threadId, target.providerThread, result);
              return result;
            }),
          );
        }),
      );
      return {
        savedAt: DateTime.formatIso(yield* DateTime.now),
        backupId: written.backup.id,
        hiddenCount: written.projection.hiddenItemIds.length,
        editedCount: written.projection.textUpdates.length,
        unlinkedCount: 0,
        heldStarted: 0,
      };
    }),
  });
});

export const layer = Layer.effect(ForkHistoryEdit, make);
