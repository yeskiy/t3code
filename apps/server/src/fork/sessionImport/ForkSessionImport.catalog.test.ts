import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkSessionCatalogEvent,
  ForkSessionImportError,
} from "@t3tools/contracts/forkSessionImport";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { makeForkSessionCatalog } from "./catalog.ts";
import {
  SESSION_ID,
  claudeInstance,
  claudeSession,
  codexInstance,
  codexRollout,
  codexRolloutName,
  instanceId,
  layerFixtureSettings,
  layerStores,
  linkFolder,
  makeTempDir,
  seedImportedThread,
  writeFixture,
} from "./sessionImport.testkit.ts";

const uuid = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

const layerCountingFileSystem = (reads: Ref.Ref<number>) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fileSystem) =>
      FileSystem.FileSystem.of({
        ...fileSystem,
        readFileString: (path, encoding) =>
          Ref.update(reads, (count) => count + 1).pipe(
            Effect.andThen(fileSystem.readFileString(path, encoding)),
          ),
      }),
    ),
  ).pipe(Layer.provide(NodeServices.layer));

const collect = (stream: Stream.Stream<ForkSessionCatalogEvent, ForkSessionImportError>) =>
  stream.pipe(
    Stream.runCollect,
    Effect.map((events) => Array.from(events)),
  );

const rowsOf = (events: ReadonlyArray<ForkSessionCatalogEvent>) =>
  events.flatMap((event) => (event.type === "rows" ? event.rows : []));

it.layer(NodeServices.layer)("ForkSessionImport catalog", (it) => {
  it.effect("lists one row per file seen by two instances and reads each file once", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const shared = path.join(tmp, "shared");
      [0, 1, 2].forEach((index) =>
        writeFixture(
          path.join(shared, "E--x", `${uuid(index)}.jsonl`),
          claudeSession({ cwd: "E:/x", sessionId: uuid(index) }),
        ),
      );
      linkFolder(shared, path.join(tmp, "claude", "projects"));
      linkFolder(shared, path.join(tmp, "claude-pag", "projects"));
      const reads = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const catalog = yield* makeForkSessionCatalog();
        const first = yield* collect(catalog.catalog({}));
        const rows = rowsOf(first);
        expect(rows).toHaveLength(3);
        expect(rows.map((row) => row.instances.map((entry) => entry.instanceId))).toEqual([
          ["claudeAgent", "claudeWork"],
          ["claudeAgent", "claudeWork"],
          ["claudeAgent", "claudeWork"],
        ]);
        expect(first.at(-1)).toMatchObject({ type: "done", totalRows: 3, cuts: [] });
        expect(first).toContainEqual({ type: "progress", filesFound: 3, filesRead: 3 });
        expect(yield* Ref.get(reads)).toBe(3);

        expect(rowsOf(yield* collect(catalog.catalog({})))).toHaveLength(3);
        expect(yield* Ref.get(reads)).toBe(3);

        yield* collect(catalog.catalog({ refresh: true }));
        expect(yield* Ref.get(reads)).toBe(6);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerStores,
            layerFixtureSettings(tmp, {
              [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude")),
              [instanceId("claudeWork")]: claudeInstance(path.join(tmp, "claude-pag")),
            }),
            layerCountingFileSystem(reads),
          ),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("lists the thread of an imported session and reports Codex subagents as a cut", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const claudeFile = writeFixture(
        path.join(tmp, "claude", "projects", "E--x", `${SESSION_ID}.jsonl`),
        claudeSession({ cwd: "E:/x" }),
      );
      writeFixture(
        path.join(tmp, "codex", "sessions", "2026", "08", "24", codexRolloutName(uuid(9))),
        codexRollout({ cwd: "E:/x", threadId: uuid(9), subagent: true }),
      );
      const result = yield* Effect.gen(function* () {
        const threadId = yield* seedImportedThread({
          filePath: claudeFile,
          provider: "claudeAgent",
          instanceId: instanceId("claudeAgent"),
          sessionId: SESSION_ID,
          projectId: ProjectId.make("project-x"),
        });
        const catalog = yield* makeForkSessionCatalog();
        return { threadId, events: yield* collect(catalog.catalog({})) };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerStores,
            layerFixtureSettings(tmp, {
              [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude")),
              [instanceId("codex")]: codexInstance(path.join(tmp, "codex")),
            }),
          ),
        ),
      );
      expect(rowsOf(result.events).map((row) => row.imported)).toEqual([
        [
          {
            threadId: result.threadId,
            instanceId: "claudeAgent",
            projectId: "project-x",
            deleted: false,
          },
        ],
      ]);
      expect(result.events.at(-1)).toMatchObject({
        type: "done",
        totalRows: 1,
        cuts: [
          {
            provider: "codex",
            instanceId: "codex",
            reason: "Codex subagent sessions are not listed. They belong to their parent.",
            count: 1,
          },
        ],
      });
    }).pipe(Effect.scoped),
  );
});
