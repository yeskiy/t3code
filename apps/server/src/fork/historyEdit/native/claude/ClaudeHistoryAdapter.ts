// T3 Claude items keep the entry uuid, `<message id>:text:<n>`, `:thinking:<n>`, or the tool_use id
// in nativeItemRef.nativeId. The item map links entries to items through those ids.
import {
  type ForkHistoryBackup,
  ForkHistoryEditError,
  type ProviderInstanceId,
  type ThreadId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";

import * as ServerConfig from "../../../../config.ts";
import { resolveClaudeHomePath } from "../../../../provider/Drivers/ClaudeHome.ts";
import { ServerSettingsService } from "../../../../serverSettings.ts";

import { listBackups, readBackup, writeBackup } from "../../backups.ts";
import { expandDeleteGroups } from "../../core/entries.ts";
import {
  expectedOf,
  type HistoryOp,
  type NativeContext,
  type NativeHistoryAdapter,
} from "../NativeHistoryAdapter.ts";
import { type ClaudeEntry, claudeEntries } from "./claudeEntries.ts";
import { parseJsonl, serializeJsonl } from "./core/jsonl.ts";
import { type Op, tryApply } from "./core/ops.ts";
import type { Transcript } from "./core/types.ts";
import { validate } from "./core/validate.ts";
import { claudePatch } from "./projectionMirror.ts";
import {
  listBackups as listOldBackups,
  locateTranscript,
  readBackup as readOldBackup,
  readFresh,
  settle,
  writeTranscript,
} from "./transcriptFiles.ts";

export interface ClaudeState {
  readonly threadId: ThreadId;
  readonly path: string;
  readonly sessionId: string;
  readonly transcript: Transcript;
  readonly entries: ReadonlyArray<ClaudeEntry>;
}

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const OLD_PREFIX = "oldEditor:";

const failWith = (code: ForkHistoryEditError["code"], detail: string, backup?: string) =>
  new ForkHistoryEditError({ code, detail, ...(backup === undefined ? {} : { backup }) });

const opsFor = (
  state: ClaudeState,
  ops: ReadonlyArray<HistoryOp>,
): Result.Result<ReadonlyArray<Op>, ForkHistoryEditError> => {
  const byId = new Map(state.entries.map((entry) => [entry.entry.id, entry] as const));
  const named = ops.flatMap((op) => (op.kind === "delete" ? op.ids : [op.id]));
  const unknown = named.find((id) => !byId.has(id));
  if (unknown !== undefined) {
    return Result.fail(
      failWith("changed", `Entry ${unknown} no longer exists. Reload the history.`),
    );
  }
  const deleted = expandDeleteGroups(
    state.entries.map((entry) => entry.entry),
    ops.flatMap((op) => (op.kind === "delete" ? op.ids : [])),
  );
  const deletedEntries = [...deleted].flatMap((id) => {
    const entry = byId.get(id);
    return entry === undefined ? [] : [entry];
  });
  if (deletedEntries.some((entry) => entry.ref.type === "fixed")) {
    return Result.fail(failWith("invalid", "An entry before the compaction is read-only."));
  }
  const units = [
    ...new Set(
      deletedEntries.flatMap((entry) => (entry.ref.type === "unit" ? [entry.ref.unitKey] : [])),
    ),
  ];
  const tools = deletedEntries.flatMap((entry) =>
    entry.ref.type === "tool" ? [entry.ref.toolUseId] : [],
  );
  const changes = ops.flatMap((op): ReadonlyArray<Op | "badBlock"> => {
    if (op.kind === "delete" || deleted.has(op.id)) return [];
    const entry = byId.get(op.id);
    if (entry === undefined) return [];
    if (op.kind === "trimOutput") {
      return entry.ref.type === "tool"
        ? [{ kind: "trimToolResult", toolUseId: entry.ref.toolUseId, head: op.head, tail: op.tail }]
        : ["badBlock"];
    }
    const ref = entry.textRefs[op.block];
    if (ref === undefined) return ["badBlock"];
    return entry.entry.kind === "assistant" && ref.block !== null
      ? [{ kind: "editAssistantText", uuid: ref.uuid, block: ref.block, text: op.text }]
      : entry.entry.kind === "user"
        ? [{ kind: "editUserText", uuid: ref.uuid, block: ref.block, text: op.text }]
        : ["badBlock"];
  });
  if (changes.includes("badBlock")) {
    return Result.fail(failWith("changed", "A change names a part that the entry does not have."));
  }
  return Result.succeed([
    ...(units.length === 0 ? [] : [{ kind: "deleteUnits" as const, units }]),
    ...tools.map((toolUseId) => ({ kind: "removeToolCall" as const, toolUseId })),
    ...changes.filter((change): change is Op => change !== "badBlock"),
  ]);
};

const entriesOf = (state: Pick<ClaudeState, "transcript">, ctx: NativeContext) =>
  claudeEntries({ transcript: state.transcript, items: ctx.turnItems, threadId: ctx.threadId });

const snapshotOf = (entries: ReadonlyArray<ClaudeEntry>, key: string) => ({
  driver: CLAUDE,
  providerLabel: "Claude",
  baseKey: key,
  entries: entries.map((entry) => entry.entry),
  notes: entries.some((entry) => entry.entry.lock === "beforeCompaction")
    ? ["Entries before the last compaction are read-only. The model no longer reads them."]
    : [],
});

export const makeClaudeHistoryAdapter = (input: {
  readonly stateDir: string;
  readonly configDir: (instanceId: ProviderInstanceId) => Effect.Effect<string>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly settlePause?: Duration.Duration;
}): NativeHistoryAdapter<ClaudeState> => {
  const provide = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, input.fileSystem),
      Effect.provideService(Path.Path, input.path),
    );
  const pauseMs = Duration.toMillis(input.settlePause ?? Duration.millis(400));

  const locate = Effect.fn("ClaudeHistoryAdapter.locate")(function* (ctx: NativeContext) {
    const sessionId = ctx.providerThread.nativeThreadRef?.nativeId ?? null;
    if (sessionId === null)
      return yield* failWith("noHistory", "The thread has no Claude session yet.");
    const configDir = yield* input.configDir(ctx.instanceId);
    const path = yield* provide(locateTranscript({ configDir, sessionId }));
    if (path === null) {
      return yield* failWith("noHistory", `No session file exists for session ${sessionId}.`);
    }
    return { sessionId, path };
  });

  const read = (path: string) =>
    provide(readFresh(path)).pipe(
      Effect.mapError(() => failWith("noHistory", "The session file cannot be read.")),
    );

  const scope = (sessionId: string) => ({
    stateDir: input.stateDir,
    driver: CLAUDE,
    nativeId: sessionId,
  });

  const writeFile = (path: string, text: string) =>
    provide(writeTranscript(path, text)).pipe(
      Effect.mapError(() => failWith("writeFailed", "The session file cannot be written.")),
    );

  // Backs up the current file, writes the new text, and puts the old text back on a failure.
  const replace = Effect.fn("ClaudeHistoryAdapter.replace")(function* (request: {
    readonly path: string;
    readonly sessionId: string;
    readonly expectedKey: string | null;
    readonly text: string;
  }) {
    yield* provide(settle(request.path, pauseMs));
    const current = yield* read(request.path);
    if (request.expectedKey !== null && current.key !== request.expectedKey) {
      return yield* failWith(
        "stale",
        "The session file changed after it was loaded. Reload the history and try again.",
      );
    }
    const backup = yield* provide(
      writeBackup({ ...scope(request.sessionId), ext: "jsonl", contents: current.text }),
    );
    yield* writeFile(request.path, request.text).pipe(
      Effect.catch(() =>
        writeFile(request.path, current.text).pipe(
          Effect.ignore,
          Effect.andThen(
            Effect.fail(
              failWith(
                "writeFailed",
                `The session file cannot be written. Backup ${backup.id} holds it.`,
                backup.id,
              ),
            ),
          ),
        ),
      ),
    );
    return { backup, current };
  });

  const oldBackupText = Effect.fn("ClaudeHistoryAdapter.oldBackupText")(function* (
    target: { readonly path: string; readonly sessionId: string },
    id: string,
  ) {
    const [source, ...rest] = id.slice(OLD_PREFIX.length).split(":");
    const name = rest.join(":");
    if (source !== "t3" && source !== "legacy") {
      return yield* failWith("badBackup", "The backup name is not valid.");
    }
    return yield* provide(
      readOldBackup({
        stateDir: input.stateDir,
        sessionId: target.sessionId,
        transcriptPath: target.path,
        name,
        source,
      }),
    ).pipe(Effect.mapError(() => failWith("badBackup", `Backup ${name} cannot be read.`)));
  });

  const patchFor = Effect.fn("ClaudeHistoryAdapter.patchFor")(function* (
    ctx: NativeContext,
    base: Transcript,
    edited: Transcript,
  ) {
    return claudePatch({
      base,
      edited,
      items: ctx.turnItems,
      providerTurns: ctx.providerTurns,
      providerThreadId: ctx.providerThread.id,
      threadId: ctx.threadId,
      now: yield* DateTime.now,
    });
  });

  return {
    driver: CLAUDE,
    label: "Claude",
    support: () => Effect.succeed({ level: "full" }),

    load: Effect.fn("ClaudeHistoryAdapter.load")(function* (ctx) {
      const target = yield* locate(ctx);
      const fresh = yield* read(target.path);
      const entries = entriesOf({ transcript: fresh.base }, ctx);
      return {
        state: { ...target, threadId: ctx.threadId, transcript: fresh.base, entries },
        snapshot: snapshotOf(entries, fresh.key),
      };
    }),

    fullText: (loaded, id, part) => {
      const entry = loaded.state.entries.find((candidate) => candidate.entry.id === id);
      return entry === undefined
        ? Effect.fail(failWith("changed", `Entry ${id} no longer exists. Reload the history.`))
        : Effect.succeed(entry.full[part]);
    },

    apply: (loaded, ops) =>
      Result.flatMap(opsFor(loaded.state, ops), (coreOps) => {
        const applied = tryApply(loaded.state.transcript, coreOps);
        if (!applied.ok) return Result.fail(failWith("invalid", applied.error));
        const entries = claudeEntries({
          transcript: applied.transcript,
          items: [],
          threadId: loaded.state.threadId,
        });
        return Result.succeed({
          state: { ...loaded.state, transcript: applied.transcript, entries },
          expected: expectedOf(entries.map((entry) => entry.entry)),
        });
      }),

    validate: (loaded, draft) => {
      const result = validate(loaded.state.transcript, draft.state.transcript);
      const issue = (item: (typeof result.errors)[number]) => ({
        code: item.code,
        message: item.message,
        ...(item.uuid === undefined ? {} : { entryId: item.uuid }),
      });
      return { errors: result.errors.map(issue), warnings: result.warnings.map(issue) };
    },

    write: Effect.fn("ClaudeHistoryAdapter.write")(function* (ctx, loaded, draft) {
      const { backup } = yield* replace({
        path: loaded.state.path,
        sessionId: loaded.state.sessionId,
        expectedKey: loaded.snapshot.baseKey,
        text: serializeJsonl(draft.state.transcript),
      });
      return {
        backup,
        projection: yield* patchFor(ctx, loaded.state.transcript, draft.state.transcript),
      };
    }),

    backups: Effect.fn("ClaudeHistoryAdapter.backups")(function* (ctx) {
      const target = yield* locate(ctx);
      const fresh = yield* provide(listBackups(scope(target.sessionId)));
      const old = yield* provide(
        listOldBackups({
          stateDir: input.stateDir,
          sessionId: target.sessionId,
          transcriptPath: target.path,
        }),
      );
      return [
        ...fresh,
        ...old.map((backup): ForkHistoryBackup => ({
          id: `${OLD_PREFIX}${backup.source}:${backup.name}`,
          driver: CLAUDE,
          createdAt: backup.createdAt,
          bytes: backup.size,
          origin: "oldEditor",
        })),
      ].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
    }),

    restore: Effect.fn("ClaudeHistoryAdapter.restore")(function* (ctx, backup) {
      const target = yield* locate(ctx);
      const text = backup.id.startsWith(OLD_PREFIX)
        ? yield* oldBackupText(target, backup.id)
        : yield* provide(readBackup(scope(target.sessionId), backup.id));
      const written = yield* replace({ ...target, expectedKey: null, text });
      return {
        backup: written.backup,
        projection: yield* patchFor(ctx, written.current.base, parseJsonl(text)),
      };
    }),
  };
};

const ClaudeHomeConfig = Schema.Struct({ homePath: Schema.optional(Schema.String) });
const decodeClaudeHomeConfig = Schema.decodeUnknownOption(ClaudeHomeConfig);

// The adapter for the running server: state folder, instance home folders, real files.
export const claudeHistoryAdapter = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return makeClaudeHistoryAdapter({
    stateDir: config.stateDir,
    fileSystem,
    path,
    configDir: Effect.fn("ClaudeHistoryAdapter.configDir")(function* (instanceId) {
      const instance = (yield* settings.getSettings.pipe(Effect.orDie)).providerInstances[
        instanceId
      ];
      const homePath = Option.match(decodeClaudeHomeConfig(instance?.config), {
        onNone: () => "",
        onSome: (decoded) => decoded.homePath ?? "",
      });
      const environment = yield* mergeProviderInstanceEnvironment(
        instance?.environment,
        process.env,
      );
      return yield* resolveClaudeHomePath({ homePath }, environment).pipe(
        Effect.provideService(Path.Path, path),
      );
    }),
  });
});
