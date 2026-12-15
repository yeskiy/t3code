import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ForkHistoryEdit, layer as forkHistoryEditLayer } from "./ForkHistoryEdit.ts";
import * as ForkHistoryEditLock from "./lock/ForkHistoryEditLock.ts";
import { makeAdapters, NativeHistoryAdapters, pack } from "./native/registry.ts";
import {
  makeTestJsonlAdapter,
  serializeTestLines,
  type TestFaults,
  type TestLine,
} from "./native/testJsonl/TestJsonlAdapter.ts";
import { ForkHistorySessions } from "./sessions.ts";
import {
  appThread,
  AT,
  assistantItem,
  message,
  providerThread,
  run,
  THREAD_ID,
  userItem,
} from "./testFixtures.ts";

const LINES: ReadonlyArray<TestLine> = [
  { id: "u1", kind: "user", text: "first", item: "u1" },
  { id: "a1", kind: "assistant", text: "answer one", item: "a1" },
  { id: "u2", kind: "user", text: "second", group: "t2", item: "u2" },
  { id: "a2", kind: "assistant", text: "answer two", group: "t2", item: "a2" },
];
const ORIGINAL = serializeTestLines(LINES);

interface Harness {
  readonly filePath: string;
  readonly faults: Ref.Ref<TestFaults>;
}

const sinkLayer = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.merge(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const makeLayer = (harness: Harness, stateDir: string) =>
  forkHistoryEditLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ForkHistoryEditLock.layer,
        ThreadCommandExecutor.layer,
        IdAllocator.layer,
        Layer.succeed(ForkHistorySessions, {
          liveBackgroundWork: () => Effect.succeed(false),
          release: () => Effect.succeed(true),
        }),
        Layer.effect(
          NativeHistoryAdapters,
          Effect.gen(function* () {
            return makeAdapters([
              pack(
                makeTestJsonlAdapter({
                  stateDir,
                  faults: harness.faults,
                  fileSystem: yield* FileSystem.FileSystem,
                  path: yield* Path.Path,
                }),
              ),
            ]);
          }),
        ),
      ),
    ),
    Layer.provideMerge(sinkLayer),
  );

const seed = (filePath: string, runStatus: OrchestrationV2Run["status"]) => {
  const payloads: ReadonlyArray<(id: EventId) => OrchestrationV2DomainEvent> = [
    (id) => ({
      id,
      type: "thread.created",
      threadId: THREAD_ID,
      occurredAt: AT,
      payload: appThread(),
    }),
    (id) => ({
      id,
      type: "provider-thread.updated",
      threadId: THREAD_ID,
      occurredAt: AT,
      payload: providerThread(filePath),
    }),
    (id) => ({
      id,
      type: "run.created",
      threadId: THREAD_ID,
      occurredAt: AT,
      payload: run(runStatus),
    }),
    ...[
      message("u1", "user", "first"),
      message("a1", "assistant", "answer one"),
      message("u2", "user", "second"),
      message("a2", "assistant", "answer two"),
    ].map((payload) => (id: EventId): OrchestrationV2DomainEvent => ({
      id,
      type: "message.updated",
      threadId: THREAD_ID,
      occurredAt: AT,
      payload,
    })),
    ...[
      userItem("u1", 1, "first"),
      assistantItem("a1", 2, "answer one"),
      userItem("u2", 3, "second"),
      assistantItem("a2", 4, "answer two"),
    ].map((payload) => (id: EventId): OrchestrationV2DomainEvent => ({
      id,
      type: "turn-item.updated",
      threadId: THREAD_ID,
      occurredAt: AT,
      payload,
    })),
  ];
  return Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.write({ events: payloads.map((make, n) => make(EventId.make(`event:seed:${n}`))) }),
  );
};

// Runs a test body against a seeded thread whose native history is a temp file.
const withThread = <A, E>(
  runStatus: OrchestrationV2Run["status"],
  body: (
    harness: Harness,
  ) => Effect.Effect<
    A,
    E,
    | ForkHistoryEdit
    | ForkHistoryEditLock.ForkHistoryEditLock
    | ProjectionStore.ProjectionStoreV2
    | FileSystem.FileSystem
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-history-edit-" });
    const filePath = path.join(dir, "history.jsonl");
    yield* fs.writeFileString(filePath, ORIGINAL);
    const harness: Harness = {
      filePath,
      faults: yield* Ref.make<TestFaults>({ failAfterWrite: false, dropLastByte: false }),
    };
    return yield* Effect.gen(function* () {
      yield* seed(filePath, runStatus);
      return yield* body(harness);
    }).pipe(Effect.provide(makeLayer(harness, path.join(dir, "state"))));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

const enter = Effect.flatMap(ForkHistoryEdit, (service) =>
  service.enter({ threadId: THREAD_ID, clientId: "client:test" }),
);

describe("ForkHistoryEdit", () => {
  it.effect("enters a stopped thread with a token and a snapshot", () =>
    withThread("completed", () =>
      Effect.gen(function* () {
        const entered = yield* enter;
        assert.isNotEmpty(entered.token);
        assert.deepStrictEqual(
          entered.snapshot.entries.map((entry) => entry.id),
          ["u1", "a1", "u2", "a2"],
        );
        const lock = yield* ForkHistoryEditLock.ForkHistoryEditLock;
        assert.isTrue(yield* lock.isLocked(THREAD_ID));
      }),
    ),
  );

  it.effect("refuses to enter a thread with a running turn", () =>
    withThread("running", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(enter);
        assert.strictEqual(error.code, "blocked");
        assert.deepInclude(error.reasons?.map((reason) => reason.code) ?? [], "running");
      }),
    ),
  );

  it.effect("refuses a save on a stale base key and keeps the file", () =>
    withThread("completed", (harness) =>
      Effect.gen(function* () {
        const service = yield* ForkHistoryEdit;
        const { token } = yield* enter;
        const error = yield* Effect.flip(
          service.save({ threadId: THREAD_ID, token, baseKey: "old", ops: [] }),
        );
        assert.strictEqual(error.code, "stale");
        const fs = yield* FileSystem.FileSystem;
        assert.strictEqual(yield* fs.readFileString(harness.filePath), ORIGINAL);
      }),
    ),
  );

  it.effect("refuses an invalid save with issues and keeps the file", () =>
    withThread("completed", (harness) =>
      Effect.gen(function* () {
        const service = yield* ForkHistoryEdit;
        const { token, snapshot } = yield* enter;
        const error = yield* Effect.flip(
          service.save({
            threadId: THREAD_ID,
            token,
            baseKey: snapshot.baseKey,
            ops: [{ kind: "delete", ids: ["u1", "a1", "u2"] }],
          }),
        );
        assert.strictEqual(error.code, "invalid");
        assert.deepInclude(error.issues?.map((issue) => issue.code) ?? [], "no-conversation");
        const fs = yield* FileSystem.FileSystem;
        assert.strictEqual(yield* fs.readFileString(harness.filePath), ORIGINAL);
      }),
    ),
  );

  it.effect("saves, backs up, updates the timeline, and leaves edit mode", () =>
    withThread("completed", (harness) =>
      Effect.gen(function* () {
        const service = yield* ForkHistoryEdit;
        const lock = yield* ForkHistoryEditLock.ForkHistoryEditLock;
        const released = yield* Ref.make(0);
        yield* lock.onRelease(() => Ref.update(released, (n) => n + 1));
        const { token, snapshot } = yield* enter;
        const result = yield* service.save({
          threadId: THREAD_ID,
          token,
          baseKey: snapshot.baseKey,
          ops: [
            { kind: "delete", ids: ["u2"] },
            { kind: "editText", id: "a1", block: 0, text: "edited answer" },
          ],
        });
        assert.strictEqual(result.hiddenCount, 2);
        assert.strictEqual(result.editedCount, 1);
        const fs = yield* FileSystem.FileSystem;
        assert.strictEqual(
          yield* fs.readFileString(harness.filePath),
          serializeTestLines([LINES[0]!, { ...LINES[1]!, text: "edited answer" }]),
        );
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const records = yield* projections.getThreadRecords(THREAD_ID, ["turnItems", "messages"]);
        assert.deepStrictEqual(
          records.turnItems
            .filter((item) => item.forkTranscriptHidden === true)
            .map((item) => item.id),
          ["u2", "a2"],
        );
        assert.strictEqual(
          records.messages.find((candidate) => candidate.id === "msg:a1")?.text,
          "edited answer",
        );
        assert.isFalse(yield* lock.isLocked(THREAD_ID));
        assert.strictEqual(yield* Ref.get(released), 1);
        const backups = yield* service.backups({ threadId: THREAD_ID, token }).pipe(Effect.flip);
        assert.strictEqual(backups.code, "notInEditMode");
        const again = yield* enter;
        const listed = yield* service.backups({ threadId: THREAD_ID, token: again.token });
        assert.deepStrictEqual(
          listed.map((backup) => backup.id),
          [result.backupId],
        );
      }),
    ),
  );

  it.effect("restores the file when the write fails and names the backup", () =>
    withThread("completed", (harness) =>
      Effect.gen(function* () {
        const service = yield* ForkHistoryEdit;
        yield* Ref.set(harness.faults, { failAfterWrite: true, dropLastByte: false });
        const { token, snapshot } = yield* enter;
        const error = yield* Effect.flip(
          service.save({
            threadId: THREAD_ID,
            token,
            baseKey: snapshot.baseKey,
            ops: [{ kind: "delete", ids: ["u2"] }],
          }),
        );
        assert.strictEqual(error.code, "writeFailed");
        assert.isString(error.backup);
        const fs = yield* FileSystem.FileSystem;
        assert.strictEqual(yield* fs.readFileString(harness.filePath), ORIGINAL);
      }),
    ),
  );

  it.effect("restores the backup when the re-read does not match", () =>
    withThread("completed", (harness) =>
      Effect.gen(function* () {
        const service = yield* ForkHistoryEdit;
        yield* Ref.set(harness.faults, { failAfterWrite: false, dropLastByte: true });
        const { token, snapshot } = yield* enter;
        const error = yield* Effect.flip(
          service.save({
            threadId: THREAD_ID,
            token,
            baseKey: snapshot.baseKey,
            ops: [{ kind: "editText", id: "a2", block: 0, text: "changed" }],
          }),
        );
        assert.strictEqual(error.code, "verifyFailed");
        const fs = yield* FileSystem.FileSystem;
        assert.strictEqual(yield* fs.readFileString(harness.filePath), ORIGINAL);
      }),
    ),
  );
});
