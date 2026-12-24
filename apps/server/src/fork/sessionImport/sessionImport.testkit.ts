// oxlint-disable effecttsgo/node-builtin-import -- fixtures need junctions and set modification times.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import { EventId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings as ContractServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionRuntime from "../../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";

type ProviderInstances = ContractServerSettings["providerInstances"];

export const makeTempDir = Effect.fn("sessionImport.testkit.makeTempDir")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fork-session-import-" }),
  );
});

/** Writes a file and its folders. An epoch in milliseconds sets the modification time. */
export const writeFixture = (filePath: string, contents: string, modifiedAtMs?: number): string => {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents);
  if (modifiedAtMs !== undefined) {
    NodeFS.utimesSync(filePath, modifiedAtMs / 1000, modifiedAtMs / 1000);
  }
  return filePath;
};

export const linkFolder = (target: string, link: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(link), { recursive: true });
  NodeFS.symlinkSync(target, link, "junction");
};

export const jsonl = (records: ReadonlyArray<unknown>): string =>
  records.map((record) => `${JSON.stringify(record)}\n`).join("");

export const instanceId = (value: string) => ProviderInstanceId.make(value);

export const claudeInstance = (homePath: string, extra: Record<string, unknown> = {}) => ({
  driver: ProviderDriverKind.make("claudeAgent"),
  config: { homePath },
  ...extra,
});

export const codexInstance = (homePath: string) => ({
  driver: ProviderDriverKind.make("codex"),
  config: { homePath },
});

export const piInstance = (sessionsDir: string) => ({
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  environment: [{ name: "PI_CODING_AGENT_SESSION_DIR", value: sessionsDir, sensitive: false }],
  config: {},
});

const disabled = (driver: string) => ({ driver: ProviderDriverKind.make(driver), enabled: false });

/** Settings with the given instances. Default instances stay off the real home. */
export const layerFixtureSettings = (home: string, providerInstances: ProviderInstances) =>
  Layer.mergeAll(
    ServerSettings.layerTest({
      providerInstances: {
        [instanceId("claudeAgent")]: disabled("claudeAgent"),
        [instanceId("codex")]: disabled("codex"),
        [instanceId("pi")]: disabled("pi"),
        ...providerInstances,
      },
    }),
    Layer.succeed(HostProcess.HomeDirectory, home),
    Layer.succeed(HostProcess.Environment, {}),
  );

export const SESSION_ID = "0b0f4c1e-1c1a-4d1e-9a5b-0e5b5d0f7a11";
export const CODEX_THREAD_ID = "019a0000-0000-7000-8000-000000000001";

/** A Claude session with alternating user and assistant messages. */
export const claudeSession = (input: {
  readonly cwd: string;
  readonly sessionId?: string;
  readonly messages?: number;
  readonly customTitle?: string;
}): string => {
  const sessionId = input.sessionId ?? SESSION_ID;
  return jsonl([
    ...Array.from({ length: input.messages ?? 2 }, (_, index) =>
      index % 2 === 0
        ? {
            type: "user",
            cwd: input.cwd,
            sessionId,
            uuid: `u-${index}`,
            timestamp: "2026-08-23T12:00:00.000Z",
            message: { role: "user", content: index === 0 ? "Fix the build" : `Prompt ${index}` },
          }
        : {
            type: "assistant",
            cwd: input.cwd,
            sessionId,
            uuid: `a-${index}`,
            timestamp: "2026-08-23T12:01:00.000Z",
            message: { role: "assistant", content: [{ type: "text", text: `Reply ${index}` }] },
          },
    ),
    ...(input.customTitle === undefined
      ? []
      : [{ type: "custom-title", customTitle: input.customTitle, sessionId }]),
  ]);
};

export const codexRollout = (input: {
  readonly cwd: string;
  readonly threadId?: string;
  readonly subagent?: boolean;
}): string =>
  jsonl([
    {
      type: "session_meta",
      timestamp: "2026-08-24T10:00:00.000Z",
      payload: {
        id: input.threadId ?? CODEX_THREAD_ID,
        cwd: input.cwd,
        ...(input.subagent === true ? { source: { subagent: { review: {} } } } : {}),
      },
    },
    {
      type: "event_msg",
      timestamp: "2026-08-24T10:00:00.000Z",
      payload: { type: "user_message", message: "Review this code" },
    },
    {
      type: "response_item",
      timestamp: "2026-08-24T10:01:00.000Z",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Looks good" }],
      },
    },
  ]);

export const codexRolloutName = (threadId = CODEX_THREAD_ID) =>
  `rollout-2026-08-24T10-00-00-${threadId}.jsonl`;

export const piSession = (input: { readonly cwd: string; readonly id?: string }): string =>
  jsonl([
    { type: "session", version: 3, id: input.id ?? "pi-session-1", cwd: input.cwd },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: "2026-08-24T11:00:00.000Z",
      message: { role: "user", content: [{ type: "text", text: "Plan the work" }] },
    },
    {
      type: "message",
      id: "m2",
      parentId: "m1",
      timestamp: "2026-08-24T11:01:00.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Here is a plan" }] },
    },
  ]);

/** Grows a file to the given size with zero bytes after its text. */
export const growFixture = (filePath: string, sizeBytes: number): void =>
  NodeFS.truncateSync(filePath, sizeBytes);

/** In-memory stores for import records and thread projections. */
export const layerStores = Layer.mergeAll(
  ProviderSessionRuntime.layer,
  EventSink.layer.pipe(
    Layer.provideMerge(
      Layer.merge(
        EventStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      ),
    ),
  ),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const SEED_AT = DateTime.makeUnsafe("2026-11-25T10:00:00.000Z");

const seedThread = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly instanceId: ProviderInstanceId;
  readonly deleted: boolean;
}): OrchestrationV2AppThread => ({
  id: input.threadId,
  projectId: input.projectId,
  title: "Imported",
  createdBy: "user",
  creationSource: "web",
  providerInstanceId: input.instanceId,
  modelSelection: { instanceId: input.instanceId, model: "claude-opus-5-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: input.threadId, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdAt: SEED_AT,
  updatedAt: SEED_AT,
  archivedAt: null,
  deletedAt: input.deleted ? SEED_AT : null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastVisitedAt: null,
});

/** A thread and its import record for one session file, as the upstream importer writes them. */
export const seedImportedThread = Effect.fn("sessionImport.testkit.seedImportedThread")(
  function* (input: {
    readonly filePath: string;
    readonly provider: AgentSessionSource;
    readonly instanceId: ProviderInstanceId;
    readonly sessionId: string;
    readonly projectId: ProjectId;
    readonly deleted?: boolean;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const sink = yield* EventSink.EventSinkV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const info = yield* fileSystem.stat(input.filePath);
    const threadId = ThreadId.make(`import:${input.instanceId}:${input.sessionId}`);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`event:seed:${threadId}`),
          type: "thread.created",
          threadId,
          occurredAt: SEED_AT,
          payload: seedThread({ ...input, threadId, deleted: input.deleted ?? false }),
        },
      ],
    });
    yield* runtimes.upsert({
      threadId,
      providerName: input.provider,
      providerInstanceId: input.instanceId,
      adapterKey: input.provider,
      runtimeMode: "full-access",
      status: "stopped",
      lastSeenAt: "2026-11-25T10:00:00.000Z",
      resumeCursor: null,
      runtimePayload: { cwd: "/seed" },
    });
    yield* runtimes.recordImportedTranscript({
      threadId,
      source: {
        provider: input.provider,
        providerInstanceId: input.instanceId,
        providerSessionId: input.sessionId,
        filePath: input.filePath,
        size: Number(info.size),
        mtimeMs: Option.getOrNull(Option.map(info.mtime, (date) => date.getTime())),
        device: Number(info.dev),
        inode: Option.getOrNull(Option.map(info.ino, String)),
        birthtimeMs: Option.getOrNull(Option.map(info.birthtime, (date) => date.getTime())),
      },
    });
    return threadId;
  },
);
