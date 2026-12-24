// oxlint-disable effecttsgo/node-builtin-import -- the test compares file hashes with node:crypto.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkSessionImportItem } from "@t3tools/contracts/forkSessionImport";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionRuntime from "../../persistence/ProviderSessionRuntime.ts";
import { forkClaudeProjectSlug } from "./claudeSlug.ts";
import {
  layerImportPersistence,
  makeForkImportStack,
  stackProject,
} from "./importStack.testkit.ts";
import {
  CODEX_THREAD_ID,
  SESSION_ID,
  claudeInstance,
  claudeSession,
  codexInstance,
  codexRollout,
  codexRolloutName,
  instanceId,
  linkFolder,
  makeTempDir,
  writeFixture,
} from "./sessionImport.testkit.ts";

type Stack = Effect.Success<ReturnType<typeof makeForkImportStack>>;

const OLD_MTIME_MS = 1_700_000_000_000;

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const uuid = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

/** Lists the catalog, then imports the given rows of it. */
const importRows = (
  stack: Stack,
  pick: (row: { readonly sessionId: string; readonly filePath: string }) => boolean,
  target: { readonly instanceId: string; readonly projectId: string },
  expectedRoots: Record<string, string>,
) =>
  Effect.gen(function* () {
    const rows = yield* stack.service.catalog({}).pipe(
      Stream.runCollect,
      Effect.map((events) =>
        Array.from(events).flatMap((event) => (event.type === "rows" ? event.rows : [])),
      ),
    );
    const items = rows.filter(pick).map((row): ForkSessionImportItem => ({
      key: row.key,
      instanceId: instanceId(target.instanceId),
      projectId: ProjectId.make(target.projectId),
    }));
    return yield* stack.service.run({
      items,
      expectedRoots: Object.fromEntries(
        Object.entries(expectedRoots).map(([id, root]) => [ProjectId.make(id), root]),
      ),
    });
  });

/** The imported message count and whether the thread holds the history-truncated marker. */
const threadHistory = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const events = yield* EventStore.EventStoreV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const stored = Array.from(yield* events.read({ threadId }).pipe(Stream.runCollect));
    return {
      messages: (yield* projections.getThreadRecords(threadId, ["messages"])).messages.length,
      truncated: JSON.stringify(stored).includes("history-truncated"),
    };
  });

const threadExists = (threadId: string) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    return (yield* projections.findThread(ThreadId.make(threadId))) !== null;
  });

const runtimeCwd = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const runtime = (yield* runtimes.list()).find((row) => row.threadId === threadId);
    return runtime?.runtimePayload as { readonly cwd?: string } | undefined;
  });

const claudeStack = (
  tmp: string,
  path: Path.Path,
  projects: ReadonlyArray<ReturnType<typeof stackProject>>,
  extra: Record<string, unknown> = {},
  options?: { readonly maxHistoryBytes: number },
) =>
  makeForkImportStack({
    home: tmp,
    providerInstances: {
      [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude"), extra),
    },
    projects,
    ...(options === undefined ? {} : { options }),
  });

const writeClaude = (path: Path.Path, tmp: string, cwd: string, messages = 2, mtimeMs?: number) =>
  writeFixture(
    path.join(tmp, "claude", "projects", forkClaudeProjectSlug(cwd), `${SESSION_ID}.jsonl`),
    claudeSession({ cwd, messages }),
    mtimeMs,
  );

it.layer(NodeServices.layer)("ForkSessionImport run", (it) => {
  it.effect("imports all 450 messages of a session in its own project", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      const filePath = writeClaude(path, tmp, a, 450);
      const before = sha256(yield* fileSystem.readFile(filePath));
      const stack = yield* claudeStack(tmp, path, [stackProject("a", a)]);
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeAgent", projectId: "a" },
        { a },
      );
      const threadId = ThreadId.make(`import:claudeAgent:${SESSION_ID}`);
      expect(result.outcomes).toEqual([
        expect.objectContaining({ status: "imported", threadId, copiedTo: null, message: null }),
      ]);
      expect(yield* threadHistory(threadId)).toEqual({ messages: 450, truncated: false });
      expect(sha256(yield* fileSystem.readFile(filePath))).toBe(before);
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("keeps the upstream window for a session above the history limit", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      writeClaude(path, tmp, a, 450);
      const stack = yield* claudeStack(
        tmp,
        path,
        [stackProject("a", a)],
        {},
        {
          maxHistoryBytes: 4096,
        },
      );
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeAgent", projectId: "a" },
        { a },
      );
      expect(result.outcomes[0]).toMatchObject({
        status: "imported",
        message: "Imported the last 200 messages. The session is larger than the history limit.",
      });
      expect(yield* threadHistory(ThreadId.make(`import:claudeAgent:${SESSION_ID}`))).toEqual({
        messages: 200,
        truncated: true,
      });
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("imports a copy of a Claude session into a project with another root", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      const b = path.join(tmp, "b");
      const filePath = writeClaude(path, tmp, a);
      const before = sha256(yield* fileSystem.readFile(filePath));
      const stack = yield* claudeStack(tmp, path, [stackProject("a", a), stackProject("b", b)]);
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeAgent", projectId: "b" },
        { b },
      );
      const outcome = result.outcomes[0]!;
      expect(outcome.status).toBe("imported");
      expect(path.dirname(outcome.copiedTo ?? "")).toBe(
        path.join(tmp, "claude", "projects", forkClaudeProjectSlug(b)),
      );
      const newId = path.basename(outcome.copiedTo ?? "", ".jsonl");
      expect(newId).not.toBe(SESSION_ID);
      expect(outcome.threadId).toBe(`import:claudeAgent:${newId}`);
      expect((yield* runtimeCwd(ThreadId.make(`import:claudeAgent:${newId}`)))?.cwd).toBe(b);
      expect(sha256(yield* fileSystem.readFile(filePath))).toBe(before);

      const again = yield* importRows(
        stack,
        (row) => row.filePath === filePath,
        { instanceId: "claudeAgent", projectId: "b" },
        { b },
      );
      expect(again.outcomes).toEqual([
        expect.objectContaining({ status: "already_imported", threadId: outcome.threadId }),
      ]);
      expect(yield* fileSystem.readDirectory(path.dirname(outcome.copiedTo ?? ""))).toEqual([
        `${newId}.jsonl`,
      ]);
      const source = (yield* stack.service.catalog({}).pipe(Stream.runCollect))
        .flatMap((event) => (event.type === "rows" ? event.rows : []))
        .find((row) => row.filePath === filePath);
      expect(source?.imported.map((thread) => thread.projectId)).toEqual(["b"]);
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("imports a Codex session into another folder without a file change", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      const b = path.join(tmp, "b");
      const filePath = writeFixture(
        path.join(tmp, "codex", "sessions", "2026", "08", "24", codexRolloutName()),
        codexRollout({ cwd: a }),
      );
      const before = sha256(yield* fileSystem.readFile(filePath));
      const stack = yield* makeForkImportStack({
        home: tmp,
        providerInstances: { [instanceId("codex")]: codexInstance(path.join(tmp, "codex")) },
        projects: [stackProject("b", b)],
      });
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "codex", projectId: "b" },
        { b },
      );
      const threadId = ThreadId.make(`import:codex:${CODEX_THREAD_ID}`);
      expect(result.outcomes[0]).toMatchObject({ status: "imported", threadId, copiedTo: null });
      expect((yield* runtimeCwd(threadId))?.cwd).toBe(b);
      expect(sha256(yield* fileSystem.readFile(filePath))).toBe(before);
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("imports a shared file on the chosen instance only", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      const shared = path.join(tmp, "shared");
      writeFixture(
        path.join(shared, forkClaudeProjectSlug(a), `${SESSION_ID}.jsonl`),
        claudeSession({ cwd: a }),
      );
      linkFolder(shared, path.join(tmp, "claude", "projects"));
      linkFolder(shared, path.join(tmp, "claude-pag", "projects"));
      const stack = yield* makeForkImportStack({
        home: tmp,
        providerInstances: {
          [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude")),
          [instanceId("claudeWork")]: claudeInstance(path.join(tmp, "claude-pag")),
        },
        projects: [stackProject("a", a)],
      });
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeWork", projectId: "a" },
        { a },
      );
      expect(result.outcomes[0]).toMatchObject({
        status: "imported",
        threadId: `import:claudeWork:${SESSION_ID}`,
      });
      expect(yield* threadExists(`import:claudeWork:${SESSION_ID}`)).toBe(true);
      expect(yield* threadExists(`import:claudeAgent:${SESSION_ID}`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("refuses an item that the workspace guard refuses and makes no thread", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const pag = path.join(tmp, "@pag");
      writeClaude(path, tmp, pag);
      const stack = yield* claudeStack(tmp, path, [stackProject("pag", pag)], {
        workspaceGuard: { deny: [pag] },
      });
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeAgent", projectId: "pag" },
        { pag },
      );
      expect(result.outcomes[0]).toMatchObject({ status: "refused", threadId: null });
      expect(result.outcomes[0]!.message).toContain(pag);
      expect(yield* threadExists(`import:claudeAgent:${SESSION_ID}`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("imports a session that is years old", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      writeClaude(path, tmp, a, 2, OLD_MTIME_MS);
      const stack = yield* claudeStack(tmp, path, [stackProject("a", a)]);
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeAgent", projectId: "a" },
        { a },
      );
      expect(result.outcomes[0]).toMatchObject({ status: "imported" });
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("imports 150 sessions for one project in groups of 100 or fewer", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      Array.from({ length: 150 }, (_, index) =>
        writeFixture(
          path.join(tmp, "claude", "projects", forkClaudeProjectSlug(a), `${uuid(index)}.jsonl`),
          claudeSession({ cwd: a, sessionId: uuid(index) }),
        ),
      );
      const stack = yield* claudeStack(tmp, path, [stackProject("a", a)]);
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeAgent", projectId: "a" },
        { a },
      );
      expect(result.outcomes).toHaveLength(150);
      expect(result.outcomes.filter((outcome) => outcome.status === "imported")).toHaveLength(150);
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("fails a moved project and removes the copy that no thread uses", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      const b = path.join(tmp, "b");
      writeClaude(path, tmp, a);
      const stack = yield* claudeStack(tmp, path, [stackProject("a", a), stackProject("b", b)]);
      const result = yield* importRows(
        stack,
        () => true,
        { instanceId: "claudeAgent", projectId: "b" },
        { b: path.join(tmp, "moved") },
      );
      expect(result.outcomes[0]).toMatchObject({
        status: "failed",
        message:
          "Project 'b' changed directories. Scan for projects again before importing history.",
      });
      const copyFolder = path.join(tmp, "claude", "projects", forkClaudeProjectSlug(b));
      expect(
        (yield* fileSystem.readDirectory(copyFolder)).filter((name) => name.endsWith(".jsonl")),
      ).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );

  it.effect("blocks a Codex session that another project already holds", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const a = path.join(tmp, "a");
      const b = path.join(tmp, "b");
      writeFixture(
        path.join(tmp, "codex", "sessions", "2026", "08", "24", codexRolloutName()),
        codexRollout({ cwd: a }),
      );
      const stack = yield* makeForkImportStack({
        home: tmp,
        providerInstances: { [instanceId("codex")]: codexInstance(path.join(tmp, "codex")) },
        projects: [stackProject("a", a), stackProject("b", b)],
      });
      const target = (projectId: string) => ({ instanceId: "codex", projectId });
      const first = yield* importRows(stack, () => true, target("a"), { a });
      expect(first.outcomes[0]).toMatchObject({ status: "imported" });
      const second = yield* importRows(stack, () => true, target("b"), { b });
      expect(second.outcomes[0]).toMatchObject({
        status: "failed",
        message: "Already imported into a. A Codex or Pi session can be in one project only.",
      });
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const shell = yield* projections.getThreadShell(
        ThreadId.make(`import:codex:${CODEX_THREAD_ID}`),
      );
      expect(shell?.projectId).toBe("a");
    }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
  );
});
