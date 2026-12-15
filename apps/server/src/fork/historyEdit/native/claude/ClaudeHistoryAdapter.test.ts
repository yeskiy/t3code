import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";

import { providerThread } from "../../testFixtures.ts";
import {
  expectedOf,
  type HistoryOp,
  type Loaded,
  type NativeContext,
  type NativeHistoryAdapter,
  sameExpected,
} from "../NativeHistoryAdapter.ts";
import { type ClaudeState, makeClaudeHistoryAdapter } from "./ClaudeHistoryAdapter.ts";
import { parseJsonl } from "./core/jsonl.ts";
import { activeLeaf, activePath, byUuid } from "./core/model.ts";

const SESSION_ID = "4f1c2b3a-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const CLAUDE = ProviderDriverKind.make("claudeAgent");

const ctx: NativeContext = {
  threadId: ThreadId.make("thread:history-edit"),
  providerThread: {
    ...providerThread(SESSION_ID),
    driver: CLAUDE,
    nativeThreadRef: { driver: CLAUDE, nativeId: SESSION_ID, strength: "strong" },
  },
  instanceId: providerThread(SESSION_ID).providerInstanceId,
  turnItems: [],
  providerTurns: [],
};

const fixture = (name: string) =>
  Effect.flatMap(Path.Path, (path) =>
    Effect.flatMap(FileSystem.FileSystem, (fs) =>
      fs.readFileString(path.join(import.meta.dirname, "fixtures", name)),
    ),
  );

// Puts a fixture where Claude keeps the session file and returns an adapter over it.
const setup = (text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-history-" });
    const configDir = path.join(root, "claude");
    const stateDir = path.join(root, "state");
    const filePath = path.join(configDir, "projects", "C--work", `${SESSION_ID}.jsonl`);
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, text);
    const adapter = makeClaudeHistoryAdapter({
      stateDir,
      configDir: () => Effect.succeed(configDir),
      fileSystem: fs,
      path,
      settlePause: Duration.zero,
    });
    return { adapter, filePath, stateDir, fs, path };
  });

const applied = (
  adapter: NativeHistoryAdapter<ClaudeState>,
  loaded: Loaded<ClaudeState>,
  ops: ReadonlyArray<HistoryOp>,
) => {
  const result = adapter.apply(loaded, ops);
  if (Result.isFailure(result)) throw new Error(result.failure.detail);
  return result.success;
};

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("ClaudeHistoryAdapter", () => {
  it.effect("loads the active path with one entry per tool call and read-only thinking", () =>
    run(
      Effect.gen(function* () {
        const { adapter } = yield* setup(yield* fixture("plain-chat.jsonl"));
        const loaded = yield* adapter.load(ctx);
        const entries = loaded.snapshot.entries;
        assert.deepStrictEqual(
          entries.map((entry) => [entry.id, entry.kind]),
          [
            ["u1", "user"],
            ["a1t", "reasoning"],
            ["a1", "assistant"],
            ["toolu_1", "tool"],
            ["a3", "assistant"],
            ["u2", "user"],
            ["a4", "assistant"],
          ],
        );
        const thinking = entries.find((entry) => entry.id === "a1t");
        const reply = entries.find((entry) => entry.id === "a1");
        assert.isFalse(thinking?.can.delete);
        assert.strictEqual(thinking?.deleteGroup, reply?.deleteGroup);
        assert.strictEqual(
          entries.find((entry) => entry.id === "toolu_1")?.tool?.output,
          "file.txt",
        );
        assert.deepStrictEqual(
          entries.map((entry) => entry.turn),
          [0, 0, 0, 0, 0, 1, 1],
        );
      }),
    ),
  );

  it.effect("locks entries before the last compaction, the markers, and the handoff prompt", () =>
    run(
      Effect.gen(function* () {
        const compacted = yield* setup(yield* fixture("compacted.jsonl"));
        const entries = (yield* compacted.adapter.load(ctx)).snapshot.entries;
        assert.deepStrictEqual(
          entries.map((entry) => [entry.id, entry.lock]),
          [
            ["u1", "beforeCompaction"],
            ["a1t", "beforeCompaction"],
            ["a1", "beforeCompaction"],
            ["b1", "compactionMarker"],
            ["s1", "compactionMarker"],
            ["u3", null],
            ["a5t", null],
            ["a5", null],
          ],
        );
        const handoff = yield* setup(yield* fixture("handoff.jsonl"));
        const locks = (yield* handoff.adapter.load(ctx)).snapshot.entries.map((entry) => [
          entry.id,
          entry.lock,
        ]);
        assert.deepInclude(locks, ["h1", "handoff"]);
        assert.deepInclude(locks, ["m1", "providerMeta"]);
      }),
    ),
  );

  it.effect("deletes a middle user message and relinks its child", () =>
    run(
      Effect.gen(function* () {
        const { adapter } = yield* setup(yield* fixture("plain-chat.jsonl"));
        const loaded = yield* adapter.load(ctx);
        const draft = applied(adapter, loaded, [{ kind: "delete", ids: ["u2"] }]);
        const path = activePath(draft.state.transcript).map((entry) => entry.uuid);
        assert.deepStrictEqual(path, ["u1", "a1t", "a1", "a2", "r1", "a3", "a4"]);
        assert.strictEqual(byUuid(draft.state.transcript).get("a4")?.parentUuid, "a3");
        assert.deepStrictEqual(adapter.validate(loaded, draft).errors, []);
      }),
    ),
  );

  it.effect("moves the leaf and the head ref when the last reply goes", () =>
    run(
      Effect.gen(function* () {
        const { adapter } = yield* setup(yield* fixture("plain-chat.jsonl"));
        const loaded = yield* adapter.load(ctx);
        const draft = applied(adapter, loaded, [{ kind: "delete", ids: ["a4"] }]);
        assert.strictEqual(activeLeaf(draft.state.transcript), "u2");
        const written = yield* adapter.write(ctx, loaded, draft);
        assert.strictEqual(written.projection.headRef, "u2");
      }),
    ),
  );

  it.effect("deletes one of two parallel tool calls and keeps the other with its result", () =>
    run(
      Effect.gen(function* () {
        const { adapter } = yield* setup(yield* fixture("parallel-tools.jsonl"));
        const loaded = yield* adapter.load(ctx);
        assert.deepStrictEqual(
          loaded.snapshot.entries.map((entry) => entry.id),
          ["p-u1", "p-a1", "toolu_p1", "toolu_p2", "p-a2"],
        );
        const draft = applied(adapter, loaded, [{ kind: "delete", ids: ["toolu_p1"] }]);
        const kept = byUuid(draft.state.transcript);
        assert.isFalse(kept.has("p-t1"));
        assert.isFalse(kept.has("p-r1"));
        assert.isTrue(kept.has("p-t2") && kept.has("p-r2"));
        assert.deepStrictEqual(adapter.validate(loaded, draft).errors, []);
      }),
    ),
  );

  it.effect("edits assistant text and keeps the thinking line byte-equal", () =>
    run(
      Effect.gen(function* () {
        const { adapter, filePath, fs } = yield* setup(yield* fixture("plain-chat.jsonl"));
        const original = yield* fs.readFileString(filePath);
        const loaded = yield* adapter.load(ctx);
        const draft = applied(adapter, loaded, [
          { kind: "editText", id: "a1", block: 0, text: "edited reply" },
        ]);
        assert.deepStrictEqual(adapter.validate(loaded, draft).errors, []);
        yield* adapter.write(ctx, loaded, draft);
        const lines = (yield* fs.readFileString(filePath)).split("\n");
        assert.strictEqual(lines[2], original.split("\n")[2]);
        assert.include(lines[3], "edited reply");
      }),
    ),
  );

  it.effect("trims a long tool result and keeps the error flag", () =>
    run(
      Effect.gen(function* () {
        const big = "x".repeat(50_000);
        const text = (yield* fixture("parallel-tools.jsonl")).replace('"guide.md"', `"${big}"`);
        const { adapter, filePath, fs } = yield* setup(text);
        const loaded = yield* adapter.load(ctx);
        assert.strictEqual(
          loaded.snapshot.entries.find((entry) => entry.id === "toolu_p2")?.tool?.outputChars,
          50_000,
        );
        const draft = applied(adapter, loaded, [
          { kind: "trimOutput", id: "toolu_p2", head: 100, tail: 100 },
        ]);
        yield* adapter.write(ctx, loaded, draft);
        const result = parseJsonl(yield* fs.readFileString(filePath)).lines.find(
          (line) => line.entry?.uuid === "p-r2",
        )?.entry?.message?.content;
        const block = Array.isArray(result) ? result[0] : undefined;
        assert.strictEqual(block?.is_error, true);
        assert.include(String(block?.content), "[T3 trimmed 49,800 characters]");
        assert.isBelow(String(block?.content).length, 300);
      }),
    ),
  );

  it.effect("reads the written file back as the draft expects", () =>
    run(
      Effect.gen(function* () {
        const { adapter } = yield* setup(yield* fixture("plain-chat.jsonl"));
        const loaded = yield* adapter.load(ctx);
        const draft = applied(adapter, loaded, [
          { kind: "delete", ids: ["toolu_1"] },
          { kind: "editText", id: "u2", block: 0, text: "two, edited" },
        ]);
        const written = yield* adapter.write(ctx, loaded, draft);
        const reread = yield* adapter.load(ctx);
        assert.deepStrictEqual(
          reread.snapshot.entries.map((entry) => entry.id),
          ["u1", "a1t", "a1", "a3", "u2", "a4"],
        );
        assert.isTrue(sameExpected(expectedOf(reread.snapshot.entries), draft.expected));
        assert.strictEqual(written.backup.origin, "t3");
      }),
    ),
  );

  it.effect("lists and restores a backup of the old editor", () =>
    run(
      Effect.gen(function* () {
        const { adapter, filePath, stateDir, fs, path } = yield* setup(
          yield* fixture("plain-chat.jsonl"),
        );
        const oldDir = path.join(stateDir, "fork", "transcript-edit", "backups", SESSION_ID);
        const oldText = yield* fixture("parallel-tools.jsonl");
        yield* fs.makeDirectory(oldDir, { recursive: true });
        yield* fs.writeFileString(path.join(oldDir, "20261125T100000Z.jsonl"), oldText);
        const backups = yield* adapter.backups(ctx);
        const old = backups.find((backup) => backup.origin === "oldEditor");
        assert.strictEqual(old?.id, "oldEditor:t3:20261125T100000Z.jsonl");
        yield* adapter.restore(ctx, old!);
        assert.strictEqual(yield* fs.readFileString(filePath), oldText);
        const after = yield* adapter.backups(ctx);
        assert.strictEqual(after.filter((backup) => backup.origin === "t3").length, 1);
      }),
    ),
  );
});
