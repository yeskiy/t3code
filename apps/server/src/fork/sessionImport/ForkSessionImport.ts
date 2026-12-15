import {
  type ForkSessionCatalogEvent,
  ForkSessionImportError,
  type ForkSessionImportItem,
  type ForkSessionResolvedItem,
  type ForkSessionResolveResult,
  type ForkSessionRunInput,
  type ForkSessionRunResult,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { forkCheckWorkspaceGuard } from "../workspaceGuard/workspaceGuard.ts";
import { makeForkSessionCatalog } from "./catalog.ts";
import { forkImportMode } from "./targets.ts";

export const FORK_MAX_HISTORY_BYTES = 512 * 1024 * 1024;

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

const notReady = Effect.fail(new ForkSessionImportError({ message: "Not ready" }));

export const make = Effect.fn("ForkSessionImport.make")(function* (
  options: ForkSessionImportOptions = {},
) {
  const maxHistoryBytes = options.maxHistoryBytes ?? FORK_MAX_HISTORY_BYTES;
  const settings = yield* ServerSettings.ServerSettingsService;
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

  return ForkSessionImport.of({
    catalog: sessionCatalog.catalog,
    resolve: Effect.fn("ForkSessionImport.resolve")(function* (input) {
      return {
        items: yield* Effect.forEach(input.items, resolveItem).pipe(Effect.provide(fileServices)),
      };
    }),
    run: Effect.fn("ForkSessionImport.run")(function* () {
      return yield* notReady;
    }),
  });
});

export const makeLayer = (options: ForkSessionImportOptions = {}) =>
  Layer.effect(ForkSessionImport, make(options));

export const layer = makeLayer();
