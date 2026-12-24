import { type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ForkSessionCatalogEvent,
  ForkSessionImportError,
  type ForkSessionImportItem,
  type ForkSessionResolvedItem,
  type ForkSessionResolveResult,
  type ForkSessionRunInput,
  type ForkSessionRunOutcome,
  type ForkSessionRunResult,
} from "@t3tools/contracts/forkSessionImport";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as AgentSessionImporter from "../../project/AgentSessionImporter.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { forkCheckWorkspaceGuard } from "../workspaceGuard/workspaceGuard.ts";
import { makeForkSessionCatalog } from "./catalog.ts";
import { type ForkCopyResult, forkCopyClaudeSession, forkRemoveClaudeCopy } from "./copySession.ts";
import { forkFileKey } from "./fileKey.ts";
import type { ForkPickedTranscript } from "./pickedTranscripts.ts";
import { forkImportMode } from "./targets.ts";

const FORK_MAX_HISTORY_BYTES = 512 * 1024 * 1024;

export interface ForkSessionImportShape {
  readonly catalog: (input: {
    readonly refresh?: boolean | undefined;
  }) => Stream.Stream<ForkSessionCatalogEvent, ForkSessionImportError>;
  readonly resolve: (input: {
    readonly items: ReadonlyArray<ForkSessionImportItem>;
  }) => Effect.Effect<ForkSessionResolveResult, ForkSessionImportError>;
  readonly run: (
    input: ForkSessionRunInput,
  ) => Effect.Effect<ForkSessionRunResult, ForkSessionImportError>;
}

export class ForkSessionImport extends Context.Service<ForkSessionImport, ForkSessionImportShape>()(
  "t3/fork/sessionImport/ForkSessionImport",
) {}

export interface ForkSessionImportOptions {
  /** History above this size per import call keeps the upstream 200-message window. */
  readonly maxHistoryBytes?: number;
}

const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${bytes} bytes`;

const MAX_ITEMS_PER_IMPORT = 100;
const WINDOWED_MESSAGE =
  "Imported the last 200 messages. The session is larger than the history limit.";

interface PreparedItem {
  readonly item: ForkSessionImportItem;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly transcript: ForkPickedTranscript;
  readonly sizeBytes: number;
  readonly copy: { readonly configDir: string; readonly result: ForkCopyResult } | null;
  readonly existed: boolean;
}

interface ImportChunk {
  readonly projectId: ProjectId;
  readonly items: ReadonlyArray<PreparedItem>;
  readonly bytes: number;
  readonly windowed: boolean;
}

const outcomeOf = (
  key: string,
  status: ForkSessionRunOutcome["status"],
  message: string | null,
): ForkSessionRunOutcome => ({ key, status, threadId: null, copiedTo: null, message });

/** Groups of one project, 100 items or fewer, whose sizes fit the history limit together. */
const chunkItems = (
  items: ReadonlyArray<PreparedItem>,
  maxHistoryBytes: number,
): ReadonlyArray<ImportChunk> =>
  items.reduce(
    (
      chunks: Array<{
        readonly projectId: ProjectId;
        readonly items: Array<PreparedItem>;
        bytes: number;
        readonly windowed: boolean;
      }>,
      item,
    ) => {
      const windowed = item.sizeBytes > maxHistoryBytes;
      const open = windowed
        ? undefined
        : chunks.findLast(
            (chunk) =>
              chunk.projectId === item.projectId &&
              !chunk.windowed &&
              chunk.items.length < MAX_ITEMS_PER_IMPORT &&
              chunk.bytes + item.sizeBytes <= maxHistoryBytes,
          );
      if (open === undefined) {
        chunks.push({ projectId: item.projectId, items: [item], bytes: item.sizeBytes, windowed });
      } else {
        open.items.push(item);
        open.bytes += item.sizeBytes;
      }
      return chunks;
    },
    [],
  );

const make = Effect.fn("ForkSessionImport.make")(function* (
  options: ForkSessionImportOptions = {},
) {
  const maxHistoryBytes = options.maxHistoryBytes ?? FORK_MAX_HISTORY_BYTES;
  const settings = yield* ServerSettings.ServerSettingsService;
  const importer = yield* AgentSessionImporter.AgentSessionImporter;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const projects = yield* ProjectService.ProjectService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const paths = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const guardDeps = { settings, projects, ...(paths === undefined ? {} : { paths }) };
  const fileServices = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const projectById = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(Effect.orElseSucceed(() => Option.none()));

  const sessionCatalog = yield* makeForkSessionCatalog({
    projects: projectStore.list().pipe(
      Effect.map((rows) =>
        rows.map((row) => ({ projectId: row.projectId, workspaceRoot: row.workspaceRoot })),
      ),
      Effect.mapError(
        (cause) =>
          new ForkSessionImportError({ message: `The projects cannot be read: ${cause.message}` }),
      ),
    ),
    allowed: (instanceId, projectId) =>
      projectById(projectId).pipe(
        Effect.flatMap((project) =>
          forkCheckWorkspaceGuard(guardDeps, {
            instanceId,
            projectId,
            cwd: Option.getOrNull(Option.map(project, (value) => value.workspaceRoot)),
          }),
        ),
        Effect.map((verdict) => verdict.type === "allowed"),
      ),
  });

  const resolveItem = Effect.fn("ForkSessionImport.resolveItem")(function* (
    item: ForkSessionImportItem,
  ) {
    const unresolved = (problem: string): ForkSessionResolvedItem => ({
      ...item,
      targetRoot: null,
      mode: "none",
      guard: { type: "allowed" },
      problems: [problem],
      blocked: true,
    });
    const entry = sessionCatalog.entry(item.key);
    if (entry === undefined)
      return unresolved("This session is not in the list. Refresh the list.");
    if (item.projectId === null) return unresolved("No target project.");
    const project = yield* projectById(item.projectId);
    if (Option.isNone(project)) return unresolved("The target project does not exist.");
    const { row } = entry;
    const targetRoot = project.value.workspaceRoot;
    const elsewhere = yield* Effect.forEach(
      row.imported.filter((thread) => !thread.deleted && thread.projectId !== item.projectId),
      (thread) =>
        Effect.map(projectById(thread.projectId), (other) =>
          Option.getOrElse(
            Option.map(other, (value) => value.title),
            () => thread.projectId,
          ),
        ),
    );
    const guard = yield* forkCheckWorkspaceGuard(guardDeps, {
      instanceId: item.instanceId,
      projectId: item.projectId,
      cwd: targetRoot,
    });
    const blocking = [
      ...(row.instances.some((instance) => instance.instanceId === item.instanceId)
        ? []
        : ["This instance cannot see the session file."]),
      ...(row.provider === "claudeAgent"
        ? []
        : elsewhere.map(
            (title) =>
              `Already imported into ${title}. A Codex or Pi session can be in one project only.`,
          )),
      ...(row.detail.type === "unreadable" ? [row.detail.reason] : []),
    ];
    const notes = [
      ...(row.provider === "claudeAgent"
        ? elsewhere.map(
            (title) =>
              `Already imported into ${title}. A new import makes a second thread from a copy.`,
          )
        : []),
      ...(row.sizeBytes > maxHistoryBytes
        ? [
            `Larger than ${sizeLabel(maxHistoryBytes)}. T3 shows the last 200 messages. The agent keeps the full session.`,
          ]
        : []),
    ];
    return {
      ...item,
      targetRoot,
      mode:
        row.provider === "claudeAgent" && elsewhere.length > 0
          ? "copy"
          : yield* forkImportMode({ provider: row.provider, cwd: row.cwd, targetRoot }),
      guard: guard.type === "allowed" ? { type: "allowed" } : guard,
      problems: [...blocking, ...notes],
      blocked: blocking.length > 0,
    } satisfies ForkSessionResolvedItem;
  });

  const liveThread = (threadId: ThreadId, projectId: ProjectId) =>
    projections.getThreadShell(threadId).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(
        (shell) => shell !== null && shell.projectId === projectId && shell.deletedAt === null,
      ),
    );

  const prepareItem = Effect.fn("ForkSessionImport.prepareItem")(function* (
    item: ForkSessionImportItem,
  ) {
    const done = (status: ForkSessionRunOutcome["status"], message: string) => ({
      type: "done" as const,
      outcome: outcomeOf(item.key, status, message),
    });
    const entry = sessionCatalog.entry(item.key);
    const resolved = yield* resolveItem(item);
    if (resolved.guard.type === "refused") return done("refused", resolved.guard.message);
    if (entry === undefined || resolved.blocked || resolved.projectId === null) {
      return done("failed", resolved.problems.join(" "));
    }
    const projectId = resolved.projectId;
    const instance = entry.file.instances.find((known) => known.instanceId === item.instanceId);
    const current = yield* Effect.all([
      fileSystem.stat(instance?.filePath ?? entry.file.primary.filePath),
      fileSystem.realPath(instance?.filePath ?? entry.file.primary.filePath),
    ]).pipe(Effect.option);
    if (
      instance === undefined ||
      Option.isNone(current) ||
      forkFileKey(current.value[0], current.value[1], platform) !== entry.file.key
    ) {
      return done("failed", "The session file changed. Refresh the list.");
    }
    const copied =
      resolved.mode === "copy"
        ? yield* forkCopyClaudeSession({
            sourcePath: instance.filePath,
            configDir: instance.homePath,
            oldCwd: entry.row.cwd,
            targetRoot: resolved.targetRoot ?? "",
            projectId,
          }).pipe(Effect.result)
        : null;
    if (copied?._tag === "Failure") return done("failed", copied.failure.message);
    const copy = copied?._tag === "Success" ? copied.success : null;
    const filePath = copy?.filePath ?? instance.filePath;
    const info =
      copy === null ? current.value[0] : yield* fileSystem.stat(filePath).pipe(Effect.orDie);
    const threadId = ThreadId.make(
      `import:${item.instanceId}:${copy?.sessionId ?? entry.row.sessionId}`,
    );
    return {
      type: "ready" as const,
      value: {
        item,
        projectId,
        threadId,
        transcript: {
          source: entry.file.provider,
          filePath,
          cwd:
            copy === null
              ? (entry.row.cwd ?? resolved.targetRoot ?? "")
              : (resolved.targetRoot ?? ""),
          providerInstanceId: item.instanceId,
          homePath: instance.homePath,
          mtimeMs: Option.getOrElse(
            Option.map(info.mtime, (date) => date.getTime()),
            () => 0,
          ),
        },
        sizeBytes: Number(info.size),
        copy: copy === null ? null : { configDir: instance.homePath, result: copy },
        existed: yield* liveThread(threadId, projectId),
      } satisfies PreparedItem,
    };
  });

  const finishItem = Effect.fn("ForkSessionImport.finishItem")(function* (
    prepared: PreparedItem,
    windowed: boolean,
    failure: string | null,
  ) {
    const imported = failure === null && (yield* liveThread(prepared.threadId, prepared.projectId));
    if (imported) {
      return {
        key: prepared.item.key,
        status: prepared.existed ? "already_imported" : "imported",
        threadId: prepared.threadId,
        copiedTo: prepared.copy?.result.filePath ?? null,
        message: windowed ? WINDOWED_MESSAGE : null,
      } satisfies ForkSessionRunOutcome;
    }
    if (prepared.copy !== null && !prepared.copy.result.reused) {
      yield* forkRemoveClaudeCopy({
        configDir: prepared.copy.configDir,
        copy: prepared.copy.result,
      });
    }
    const guard = yield* forkCheckWorkspaceGuard(guardDeps, {
      instanceId: prepared.item.instanceId,
      projectId: prepared.projectId,
    });
    return guard.type === "refused"
      ? outcomeOf(prepared.item.key, "refused", guard.message)
      : outcomeOf(
          prepared.item.key,
          "failed",
          failure ?? "The import made no thread. The server log has the reason.",
        );
  });

  const importChunk = Effect.fn("ForkSessionImport.importChunk")(function* (
    chunk: ImportChunk,
    expectedRoots: ForkSessionRunInput["expectedRoots"],
  ) {
    const expectedWorkspaceRoot = expectedRoots[chunk.projectId];
    const result = yield* importer
      .importRecentAgentThreads(
        {
          projectId: chunk.projectId,
          ...(expectedWorkspaceRoot === undefined ? {} : { expectedWorkspaceRoot }),
        },
        {
          transcripts: chunk.items.map((prepared) => prepared.transcript),
          skipRootMatch: true,
          ...(chunk.windowed ? {} : { maxMessages: Number.MAX_SAFE_INTEGER, maxHistoryBytes }),
        },
      )
      .pipe(Effect.result);
    return yield* Effect.forEach(chunk.items, (prepared) =>
      finishItem(
        prepared,
        chunk.windowed,
        result._tag === "Failure" ? result.failure.message : null,
      ),
    );
  });

  const runItems = Effect.fn("ForkSessionImport.runItems")(function* (input: ForkSessionRunInput) {
    const prepared = yield* Effect.forEach(input.items, prepareItem);
    const ready = prepared.flatMap((entry) => (entry.type === "ready" ? [entry.value] : []));
    const imported = (yield* Effect.forEach(chunkItems(ready, maxHistoryBytes), (chunk) =>
      importChunk(chunk, input.expectedRoots),
    )).flat();
    const byKey = new Map(imported.map((outcome) => [outcome.key, outcome]));
    return {
      outcomes: prepared.map((entry) =>
        entry.type === "done" ? entry.outcome : byKey.get(entry.value.item.key)!,
      ),
    } satisfies ForkSessionRunResult;
  });

  return ForkSessionImport.of({
    catalog: sessionCatalog.catalog,
    resolve: Effect.fn("ForkSessionImport.resolve")(function* (input) {
      return {
        items: yield* Effect.forEach(input.items, resolveItem).pipe(Effect.provide(fileServices)),
      };
    }),
    run: Effect.fn("ForkSessionImport.run")(function* (input) {
      return yield* runItems(input).pipe(Effect.provide(fileServices));
    }),
  });
});

export const makeLayer = (options: ForkSessionImportOptions = {}) =>
  Layer.effect(ForkSessionImport, make(options));

export const layer = makeLayer();
