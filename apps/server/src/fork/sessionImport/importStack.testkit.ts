import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  ProjectId,
  type ServerSettings as ContractServerSettings,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { CLAUDE_MODEL_SELECTION } from "../../../testkit/fixtures/shared.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../../config.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionMaintenance from "../../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProviderSessionRuntime from "../../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as AgentSessionImporter from "../../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../../project/AgentSessionScanner.ts";
import * as ProjectEnrichmentService from "../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../../project/T3ProjectFileLoader.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import * as ForkSessionImport from "./ForkSessionImport.ts";
import { layerFixtureSettings } from "./sessionImport.testkit.ts";

const SEED_TIMESTAMP = "2026-09-01T10:00:00.000Z";

const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

/** The persistence that the import stack reads from its context, as in the importer test. */
export const layerImportPersistence = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProviderSessionRuntime.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  IdAllocator.layer,
  ProjectionMaintenance.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
).pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom));

export interface ForkStackProject {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export const stackProject = (id: string, workspaceRoot: string): ForkStackProject => ({
  projectId: ProjectId.make(id),
  title: id,
  workspaceRoot,
});

/** A real session import service over real importer, scanner, and project layers. */
export const makeForkImportStack = Effect.fn("sessionImport.testkit.makeForkImportStack")(
  function* (input: {
    readonly home: string;
    readonly providerInstances: ContractServerSettings["providerInstances"];
    readonly projects: ReadonlyArray<ForkStackProject>;
    readonly options?: ForkSessionImport.ForkSessionImportOptions;
  }) {
    const layerDatabase = Layer.succeed(SqlClient.SqlClient, yield* SqlClient.SqlClient);
    const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const layerSettings = layerFixtureSettings(input.home, input.providerInstances);
    const layerWorkspacePaths = WorkspacePaths.layer.pipe(Layer.provide(NodeServices.layer));
    const layerConfig = ServerConfig.layerTest(input.home, {
      prefix: "t3-fork-session-import-config-",
    }).pipe(Layer.provide(layerNode));
    const layerProjectStore = ProjectStore.layer.pipe(Layer.provide(layerDatabase));
    const layerSink = Layer.succeed(EventSink.EventSinkV2, yield* EventSink.EventSinkV2);
    const layerProjections = Layer.succeed(
      ProjectionStore.ProjectionStoreV2,
      yield* ProjectionStore.ProjectionStoreV2,
    );
    const layerRuntimes = Layer.succeed(
      ProviderSessionRuntime.ProviderSessionRuntimeRepository,
      yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
    );
    const layerIds = Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2);
    const layerSeedProjects = Layer.effectDiscard(
      Effect.gen(function* () {
        const store = yield* ProjectStore.ProjectStoreV2;
        yield* Effect.forEach(input.projects, (project, index) =>
          store.apply({
            type: "project.created",
            eventId: EventId.make(`seed:project:${project.projectId}`),
            sequence: index + 1,
            aggregateKind: "project",
            aggregateId: project.projectId,
            occurredAt: SEED_TIMESTAMP,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: {
              projectId: project.projectId,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: SEED_TIMESTAMP,
              updatedAt: SEED_TIMESTAMP,
            },
          }),
        );
      }),
    ).pipe(Layer.provide(layerProjectStore));
    const layerProjectService = ProjectService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerProjectStore,
          layerSeedProjects,
          layerProjections,
          layerSink,
          layerIds,
          LegacyV1ThreadImporter.layer.pipe(Layer.provide(layerSink)),
          layerConfig,
          layerSettings,
          ProjectEnrichmentService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
                  resolve: () => Effect.succeed(null),
                }),
                ProjectFaviconResolver.layer.pipe(
                  Layer.provide(
                    Layer.mergeAll(
                      layerWorkspacePaths,
                      T3ProjectFileLoader.layer.pipe(Layer.provide(NodeServices.layer)),
                      NodeServices.layer,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ).pipe(
          Layer.provideMerge(layerDatabase),
          Layer.provideMerge(layerWorkspacePaths),
          Layer.provideMerge(layerNode),
        ),
      ),
    );
    const layerAdapterRegistry = ProviderAdapterRegistry.layerFromAdapters([]);
    const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
      { name: `fork-session-import-${CLAUDE_MODEL_SELECTION.instanceId}` },
      layerAdapterRegistry,
      { databaseLayer: layerDatabase, runEffectWorker: false },
    );
    const layerScanner = AgentSessionScanner.layer.pipe(
      Layer.provide(
        Layer.mergeAll(layerConfig, layerSettings, layerProjectStore, layerRuntimes, layerNode),
      ),
    );
    const layerImporter = AgentSessionImporter.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerOrchestrator,
          layerProjectService,
          layerAdapterRegistry,
          layerSink,
          layerSettings,
          layerIds,
          layerRuntimes,
          layerScanner,
          Layer.succeed(
            ProjectionMaintenance.ProjectionMaintenanceV2,
            yield* ProjectionMaintenance.ProjectionMaintenanceV2,
          ),
          Layer.succeed(
            ThreadCommandExecutor.ThreadCommandExecutor,
            yield* ThreadCommandExecutor.make,
          ),
        ),
      ),
    );
    const context = yield* Layer.build(
      ForkSessionImport.makeLayer(input.options).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            layerImporter,
            layerProjectService,
            layerProjectStore,
            layerSettings,
            layerConfig,
            layerRuntimes,
            layerProjections,
            layerNode,
          ),
        ),
      ),
    );
    return {
      service: Context.get(context, ForkSessionImport.ForkSessionImport),
      events: yield* EventStore.EventStoreV2,
    };
  },
);
