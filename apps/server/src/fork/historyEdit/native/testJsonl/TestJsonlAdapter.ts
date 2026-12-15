import {
  ForkHistoryEditError,
  type ForkHistoryEntry,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the base key hash stays synchronous.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";

import { listBackups, readBackup, writeBackup } from "../../backups.ts";
import { expandDeleteGroups, preview, trimText } from "../../core/entries.ts";
import {
  EMPTY_PATCH,
  expectedOf,
  type NativeContext,
  type HistoryOp,
  type NativeHistoryAdapter,
  type ProjectionPatch,
} from "../NativeHistoryAdapter.ts";

// One line of the test format. The file path is the native thread id.
export interface TestLine {
  readonly id: string;
  readonly kind: ForkHistoryEntry["kind"];
  readonly text: string;
  readonly group?: string;
  readonly lock?: ForkHistoryEntry["lock"];
  readonly output?: string;
  readonly item?: string;
}

export interface TestFaults {
  readonly failAfterWrite: boolean;
  readonly dropLastByte: boolean;
}

const TEST_DRIVER = ProviderDriverKind.make("testJsonl");

const failWith = (code: ForkHistoryEditError["code"], detail: string, backup?: string) =>
  new ForkHistoryEditError({ code, detail, ...(backup === undefined ? {} : { backup }) });

export const serializeTestLines = (lines: ReadonlyArray<TestLine>): string =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join("");

const parseLine = (line: string): ReadonlyArray<TestLine> => {
  try {
    return [JSON.parse(line) as TestLine];
  } catch {
    return [];
  }
};

const parse = (text: string): ReadonlyArray<TestLine> =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap(parseLine);

const entryOf = (line: TestLine, turn: number): ForkHistoryEntry => ({
  id: line.id,
  kind: line.kind,
  turn,
  time: null,
  text: preview(line.text),
  textChars: line.text.length,
  textBlocks: [{ index: 0, chars: line.text.length }],
  tool:
    line.output === undefined
      ? null
      : {
          name: "Bash",
          input: "",
          output: preview(line.output),
          outputChars: line.output.length,
          isError: false,
        },
  deleteGroup: line.group ?? line.id,
  can: {
    delete: line.lock == null && line.kind !== "reasoning",
    editText: line.lock == null && (line.kind === "user" || line.kind === "assistant"),
    trim: line.lock == null && line.output !== undefined,
  },
  lock: line.lock ?? null,
  t3ItemIds: line.item === undefined ? [] : [line.item],
});

const patchFor = (
  before: ReadonlyArray<TestLine>,
  after: ReadonlyArray<TestLine>,
): ProjectionPatch => {
  const kept = new Map(after.map((line) => [line.id, line] as const));
  return {
    ...EMPTY_PATCH,
    hiddenItemIds: before.flatMap((line) =>
      !kept.has(line.id) && line.item !== undefined ? [line.item] : [],
    ),
    textUpdates: before.flatMap((line) => {
      const next = kept.get(line.id);
      return next !== undefined && next.text !== line.text && line.item !== undefined
        ? [{ itemId: line.item, text: next.text }]
        : [];
    }),
  };
};

// A small real file adapter for the service tests. It keeps every rule of a real adapter.
export const makeTestJsonlAdapter = (input: {
  readonly stateDir: string;
  readonly faults: Ref.Ref<TestFaults>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): NativeHistoryAdapter<ReadonlyArray<TestLine>> => {
  const provide = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, input.fileSystem),
      Effect.provideService(Path.Path, input.path),
    );
  const filePath = (ctx: NativeContext) => ctx.providerThread.nativeThreadRef?.nativeId ?? "";
  const scope = (ctx: NativeContext) => ({
    stateDir: input.stateDir,
    driver: TEST_DRIVER,
    nativeId: filePath(ctx),
  });
  const writeLines = Effect.fn("TestJsonlAdapter.writeLines")(function* (
    ctx: NativeContext,
    text: string,
  ) {
    const faults = yield* Ref.get(input.faults);
    yield* provide(
      writeFileStringAtomically({
        filePath: filePath(ctx),
        contents: faults.dropLastByte ? `${text.slice(0, -2)}\n` : text,
      }),
    );
    if (faults.failAfterWrite) return yield* Effect.fail("injected write failure");
  });
  const loadText = (ctx: NativeContext) =>
    provide(input.fileSystem.readFileString(filePath(ctx))).pipe(
      Effect.mapError(() => failWith("noHistory", "The test history file cannot be read.")),
    );
  return {
    driver: TEST_DRIVER,
    label: "Test",
    support: () => Effect.succeed({ level: "full" }),
    load: (ctx) =>
      Effect.map(loadText(ctx), (text) => {
        const lines = parse(text);
        return {
          state: lines,
          snapshot: {
            driver: TEST_DRIVER,
            providerLabel: "Test",
            baseKey: NodeCrypto.createHash("sha256").update(text).digest("base64url"),
            entries: lines.map((line, index) => entryOf(line, index)),
            notes: [],
          },
        };
      }),
    fullText: (loaded, id, part) => {
      const line = loaded.state.find((candidate) => candidate.id === id);
      const text = part === "output" ? line?.output : line?.text;
      return text === undefined
        ? Effect.fail(failWith("changed", `No entry ${id} exists.`))
        : Effect.succeed(text);
    },
    apply: (loaded, ops) => {
      const known = new Set(loaded.state.map((line) => line.id));
      const unknown = ops
        .flatMap((op) => (op.kind === "delete" ? op.ids : [op.id]))
        .find((id) => !known.has(id));
      if (unknown !== undefined) {
        return Result.fail(failWith("changed", `No entry ${unknown} exists anymore.`));
      }
      const removed = expandDeleteGroups(
        loaded.snapshot.entries,
        ops.flatMap((op) => (op.kind === "delete" ? op.ids : [])),
      );
      const lastOp = <K extends HistoryOp["kind"]>(kind: K, id: string) =>
        ops.findLast(
          (op): op is Extract<HistoryOp, { readonly kind: K }> =>
            op.kind === kind && op.kind !== "delete" && op.id === id,
        );
      const state = loaded.state
        .filter((line) => !removed.has(line.id))
        .map((line) => {
          const edit = lastOp("editText", line.id);
          const trim = lastOp("trimOutput", line.id);
          return {
            ...line,
            ...(edit === undefined ? {} : { text: edit.text }),
            ...(trim === undefined || line.output === undefined
              ? {}
              : { output: trimText(line.output, trim.head, trim.tail) }),
          };
        });
      return Result.succeed({
        state,
        expected: expectedOf(state.map((line, index) => entryOf(line, index))),
      });
    },
    validate: () => ({ errors: [], warnings: [] }),
    write: Effect.fn("TestJsonlAdapter.write")(function* (ctx, loaded, draft) {
      const original = serializeTestLines(loaded.state);
      const backup = yield* provide(
        writeBackup({ ...scope(ctx), ext: "jsonl", contents: original }),
      );
      yield* writeLines(ctx, serializeTestLines(draft.state)).pipe(
        Effect.catch(() =>
          provide(writeFileStringAtomically({ filePath: filePath(ctx), contents: original })).pipe(
            Effect.ignore,
            Effect.andThen(
              Effect.fail(
                failWith(
                  "writeFailed",
                  `The history cannot be written. Backup ${backup.id} was restored.`,
                  backup.id,
                ),
              ),
            ),
          ),
        ),
      );
      return { backup, projection: patchFor(loaded.state, draft.state) };
    }),
    backups: (ctx) => provide(listBackups(scope(ctx))),
    restore: Effect.fn("TestJsonlAdapter.restore")(function* (ctx, backup) {
      const text = yield* provide(readBackup(scope(ctx), backup.id));
      const current = yield* loadText(ctx);
      yield* provide(writeFileStringAtomically({ filePath: filePath(ctx), contents: text })).pipe(
        Effect.mapError(() => failWith("writeFailed", "The backup cannot be written back.")),
      );
      return { backup, projection: patchFor(parse(current), parse(text)) };
    }),
  };
};
