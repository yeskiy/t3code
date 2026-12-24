import type { AgentSessionImportSource } from "@t3tools/contracts/agentSessions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ForkSessionCatalogEvent,
  type ForkSessionCut,
  ForkSessionImportError,
  type ForkSessionImportedThread,
  type ForkSessionRow,
} from "@t3tools/contracts/forkSessionImport";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionRuntime from "../../persistence/ProviderSessionRuntime.ts";
import type * as ServerSettings from "../../serverSettings.ts";
import { decodeImportedTranscriptPayload } from "../../project/AgentSessionScanner.ts";
import { forkCopySessionId } from "./copySession.ts";
import { type ForkDiscoveryCut, forkDiscoverSessionFiles } from "./discover.ts";
import { type ForkMergedFile, forkMergeEntries } from "./fileKey.ts";
import { forkInstanceSessionRoots } from "./instanceHomes.ts";
import { type ForkRowDetails, forkReadRowDetails } from "./rowDetails.ts";
import { type ForkProjectRoot, forkSuggestInstance, forkSuggestProject } from "./targets.ts";

const DETAIL_CONCURRENCY = 4;
const ROWS_PER_EVENT = 100;
const SUBAGENT_CUT_REASON = "Codex subagent sessions are not listed. They belong to their parent.";

export interface ForkCatalogEntry {
  readonly file: ForkMergedFile;
  readonly details: ForkRowDetails;
  readonly row: ForkSessionRow;
}

interface ImportedSource {
  readonly key: string;
  readonly source: AgentSessionImportSource;
  readonly thread: ForkSessionImportedThread;
}

const failWith = (message: string) => (cause: { readonly message: string }) =>
  new ForkSessionImportError({ message: `${message}: ${cause.message}` });

const sourceKey = (source: AgentSessionImportSource, platform: NodeJS.Platform): string =>
  source.inode !== null && String(source.inode) !== "0"
    ? `${source.device}:${source.inode}`
    : `path:${platform === "win32" ? source.filePath.toLowerCase() : source.filePath}`;

const countCuts = (cuts: ReadonlyArray<ForkDiscoveryCut>): ReadonlyArray<ForkSessionCut> => [
  ...cuts
    .reduce((counts, cut) => {
      const id = `${cut.provider}\0${cut.instanceId}\0${cut.reason}`;
      const known = counts.get(id);
      return counts.set(id, {
        provider: cut.provider,
        instanceId: cut.instanceId,
        reason: cut.reason,
        count: (known?.count ?? 0) + 1,
      });
    }, new Map<string, ForkSessionCut>())
    .values(),
];

/** Projects and guard checks for the suggested target of each row. */
export interface ForkCatalogTargets {
  readonly projects: Effect.Effect<ReadonlyArray<ForkProjectRoot>, ForkSessionImportError>;
  readonly allowed: (
    instanceId: ProviderInstanceId,
    projectId: ProjectId,
  ) => Effect.Effect<boolean>;
}

/** The cached catalog: details of each physical file, read again only when the file changes. */
export const makeForkSessionCatalog = Effect.fn("fork.sessionImport.makeCatalog")(function* (
  targets?: ForkCatalogTargets,
) {
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const platform = yield* HostProcess.Platform;
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerSettings.ServerSettingsService
  >();
  const detailCache = new Map<
    string,
    {
      readonly sizeBytes: number;
      readonly mtimeMs: number | null;
      readonly details: ForkRowDetails;
    }
  >();
  const latest = new Map<string, ForkCatalogEntry>();

  const importedSources = Effect.gen(function* () {
    const rows = yield* runtimes
      .list()
      .pipe(Effect.mapError(failWith("The import records cannot be read")));
    const perRuntime = yield* Effect.forEach(rows, (runtime) => {
      const sources = decodeImportedTranscriptPayload(runtime.runtimePayload).pipe(
        Option.flatMapNullishOr((payload) => payload.importedTranscripts),
        Option.getOrElse((): ReadonlyArray<AgentSessionImportSource> => []),
      );
      if (sources.length === 0) return Effect.succeed([]);
      return projections.getThreadShell(runtime.threadId).pipe(
        Effect.orElseSucceed(() => null),
        Effect.map((shell): ReadonlyArray<ImportedSource> =>
          shell === null
            ? []
            : sources.map((source) => ({
                key: sourceKey(source, platform),
                source,
                thread: {
                  threadId: runtime.threadId,
                  instanceId: source.providerInstanceId,
                  projectId: shell.projectId,
                  deleted: shell.deletedAt !== null,
                },
              })),
        ),
      );
    });
    return perRuntime.flat();
  });

  const detailsFor = (file: ForkMergedFile) => {
    const cached = detailCache.get(file.key);
    if (
      cached !== undefined &&
      cached.sizeBytes === file.primary.sizeBytes &&
      cached.mtimeMs === file.primary.mtimeMs
    ) {
      return Effect.succeed(cached.details);
    }
    return forkReadRowDetails(file).pipe(
      Effect.tap((details) =>
        Effect.sync(() =>
          detailCache.set(file.key, {
            sizeBytes: file.primary.sizeBytes,
            mtimeMs: file.primary.mtimeMs,
            details,
          }),
        ),
      ),
    );
  };

  const toRow = (
    file: ForkMergedFile,
    details: ForkRowDetails,
    imported: ReadonlyArray<ImportedSource>,
    suggestion: { readonly projectId: ProjectId | null; readonly instanceId: ProviderInstanceId },
    projects: ReadonlyArray<ForkProjectRoot>,
  ): ForkSessionRow => {
    const instanceIds = new Set<string>(file.instances.map((entry) => entry.instanceId));
    const copyIds = new Set(
      file.provider === "claudeAgent"
        ? projects.map((project) => forkCopySessionId(details.sessionId, project.projectId))
        : [],
    );
    const threads = imported
      .filter(
        ({ key, source }) =>
          key === file.key ||
          (source.provider === file.provider &&
            (source.providerSessionId === details.sessionId ||
              copyIds.has(source.providerSessionId)) &&
            instanceIds.has(source.providerInstanceId)),
      )
      .map(({ thread }) => thread);
    return {
      key: file.key,
      provider: file.provider,
      sessionId: details.sessionId,
      filePath: file.primary.filePath,
      title: details.title,
      firstPrompt: details.firstPrompt,
      cwd: details.cwd,
      lastActiveAt: details.lastActiveAt,
      sizeBytes: file.primary.sizeBytes,
      messageCount: details.messageCount,
      detail: details.detail,
      instances: file.instances
        .toSorted(
          (left, right) =>
            Number(left.instanceId !== suggestion.instanceId) -
            Number(right.instanceId !== suggestion.instanceId),
        )
        .map((entry) => ({ instanceId: entry.instanceId, filePath: entry.filePath })),
      imported: [...new Map(threads.map((thread) => [thread.threadId, thread])).values()],
      suggestedProjectId: suggestion.projectId,
    };
  };

  const suggest = Effect.fn("fork.sessionImport.suggest")(function* (
    file: ForkMergedFile,
    details: ForkRowDetails,
    projects: ReadonlyArray<ForkProjectRoot>,
    allowed: (instanceId: ProviderInstanceId, projectId: ProjectId) => Effect.Effect<boolean>,
  ) {
    const projectId = yield* forkSuggestProject(details.cwd, projects);
    const instanceId =
      projectId === null || targets === undefined
        ? file.primary.instanceId
        : yield* forkSuggestInstance({
            provider: file.provider,
            instances: file.instances.map((entry) => entry.instanceId),
            allowed: (instance) => allowed(instance, projectId),
          });
    return { projectId, instanceId };
  });

  const catalog = (input: { readonly refresh?: boolean | undefined }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (input.refresh === true) detailCache.clear();
        const items = yield* forkDiscoverSessionFiles(yield* forkInstanceSessionRoots()).pipe(
          Stream.runCollect,
        );
        const files = forkMergeEntries(
          items.flatMap((item) => (item.type === "file" ? [item] : [])),
        );
        const discoveryCuts = items.flatMap((item) => (item.type === "cut" ? [item] : []));
        const imported = yield* importedSources;
        const projects = targets === undefined ? [] : yield* targets.projects;
        const verdicts = new Map<string, boolean>();
        const allowed = (instanceId: ProviderInstanceId, projectId: ProjectId) =>
          verdicts.has(`${instanceId}\0${projectId}`)
            ? Effect.succeed(verdicts.get(`${instanceId}\0${projectId}`) === true)
            : (targets?.allowed(instanceId, projectId) ?? Effect.succeed(true)).pipe(
                Effect.tap((verdict) =>
                  Effect.sync(() => verdicts.set(`${instanceId}\0${projectId}`, verdict)),
                ),
              );
        const filesRead = yield* Ref.make(0);
        const subagents = yield* Ref.make<ReadonlyArray<ForkDiscoveryCut>>([]);
        latest.clear();
        const done = Effect.gen(function* () {
          const cuts = countCuts([...discoveryCuts, ...(yield* Ref.get(subagents))]);
          return {
            type: "done",
            totalRows: latest.size,
            cuts,
            scannedAt: DateTime.formatIso(yield* DateTime.now),
          } satisfies ForkSessionCatalogEvent;
        });
        return Stream.fromIterable(files).pipe(
          Stream.mapEffect(
            (file) => Effect.map(detailsFor(file), (details) => ({ file, details })),
            { concurrency: DETAIL_CONCURRENCY },
          ),
          Stream.grouped(ROWS_PER_EVENT),
          Stream.mapEffect((group) =>
            Effect.gen(function* () {
              yield* Ref.update(subagents, (known) => [
                ...known,
                ...group
                  .filter(({ details }) => details.codexSubagent)
                  .map(({ file }) => ({
                    provider: file.provider,
                    instanceId: file.primary.instanceId,
                    reason: SUBAGENT_CUT_REASON,
                  })),
              ]);
              const rows = yield* Effect.forEach(
                group.filter(({ details }) => !details.codexSubagent),
                ({ file, details }) =>
                  Effect.map(suggest(file, details, projects, allowed), (suggestion) => {
                    const row = toRow(file, details, imported, suggestion, projects);
                    latest.set(file.key, { file, details, row });
                    return row;
                  }),
              );
              const read = yield* Ref.updateAndGet(filesRead, (count) => count + group.length);
              return [
                ...(rows.length === 0 ? [] : [{ type: "rows", rows } as const]),
                { type: "progress", filesFound: files.length, filesRead: read } as const,
              ] satisfies ReadonlyArray<ForkSessionCatalogEvent>;
            }),
          ),
          Stream.flatMap((events) => Stream.fromIterable(events)),
          Stream.concat(Stream.fromEffect(done)),
        );
      }),
    ).pipe(Stream.withSpan("fork.sessionImport.catalog"), Stream.provideContext(services));

  return {
    catalog,
    /** The entry of the last catalog scan for a file key. */
    entry: (key: string): ForkCatalogEntry | undefined => latest.get(key),
  };
});
