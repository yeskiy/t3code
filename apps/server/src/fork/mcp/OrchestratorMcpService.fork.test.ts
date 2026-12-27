/* oxlint-disable t3code/no-mock-soup-in-tests -- fork test from before the upstream mock ban. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as ServerConfig from "../../config.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
// fork: agent definitions
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ForkDelegationAgents from "../delegationAgents/ForkDelegationAgents.ts";
import { forkDelegationAgentsLayerEmpty } from "../delegationAgents/delegationHooks.ts";

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-fork-mcp-service-",
}).pipe(Layer.provide(NodeServices.layer));

const layerOrchestratorService = OrchestratorMcpService.layer.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  // fork: agent definitions
  Layer.provide(forkDelegationAgentsLayerEmpty),
);

const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));

describe("OrchestratorMcpService fork delegation rules", () => {
  const parentThreadId = ThreadId.make("thread:mcp-providers-parent");
  const childThreadId = ThreadId.make("thread:mcp-providers-child");
  const parentRunId = RunId.make("run:mcp-providers-parent");
  const parentNodeId = NodeId.make("node:mcp-providers-root");
  const taskId = NodeId.make("node:mcp-providers-task");
  const projectId = ProjectId.make("project:mcp-providers");
  const codexInstanceId = ProviderInstanceId.make("codex");
  const antigravityInstanceId = ProviderInstanceId.make("antigravity");

  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:mcp-providers"),
    requestNamespace: "provider-session:mcp-providers",
    thread: {
      threadId: parentThreadId,
      providerSessionId: "provider-session:mcp-providers",
      providerInstanceId: codexInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  const providerSnapshot = (input: {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly model?: string;
    readonly enabled?: boolean;
  }): ServerProvider => ({
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: input.enabled ?? true,
    installed: input.enabled !== false,
    version: input.enabled === false ? null : "test",
    status: input.enabled === false ? "disabled" : "ready",
    auth: { status: input.enabled === false ? "unknown" : "authenticated" },
    ...(input.enabled === false ? { message: "Provider is disabled in T3 Code settings." } : {}),
    checkedAt: "2026-09-13T00:00:00.000Z",
    models:
      input.model === undefined
        ? []
        : [{ slug: input.model, name: input.model, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  });

  const providerRegistryLayer = (providers: ReadonlyArray<ServerProvider>) =>
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed(providers),
      refreshInstance: () => Effect.succeed(providers),
    });

  const adapterRegistryLayer = (instanceIds: ReadonlyArray<ProviderInstanceId>) =>
    Layer.succeed(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
        list: () => Effect.succeed(instanceIds),
        get: (instanceId) =>
          instanceIds.includes(instanceId)
            ? Effect.succeed({
                instanceId,
              } as unknown as ProviderAdapter.ProviderAdapter["Service"])
            : Effect.fail(
                new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
              ),
      }),
    );

  const parentProjection = (
    subagents: ReadonlyArray<unknown>,
    modelSelection: {
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
      readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }>;
    } = { instanceId: codexInstanceId, model: "gpt-5.4" },
  ): OrchestrationV2ThreadProjection =>
    ({
      thread: {
        id: parentThreadId,
        projectId,
        title: "MCP parent",
        createdBy: "user",
        creationSource: "web",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      runs: [
        {
          id: parentRunId,
          ordinal: 1,
          status: "running",
          rootNodeId: parentNodeId,
          providerInstanceId: codexInstanceId,
          modelSelection,
        },
      ],
      contextTransfers: [],
      subagents,
    }) as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: { id: childThreadId, title: "Child" },
    runs: [],
    contextTransfers: [],
    messages: [],
    subagents: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;

  // fork: agent definitions
  it.effect(
    "lists agents, records role-matched child agents, and blocks no-delegation children",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-mcp-agents-" });
        const agentsDir = path.join(tempDir, "agents");
        const storePath = path.join(tempDir, "fork", "delegation-agents.json");
        yield* fs.makeDirectory(agentsDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(agentsDir, "researcher.md"),
          `---
name: researcher
description: Read-only research.
roles: [research, review]
limits: [read-only, no-delegation]
defaults:
  claudeAgent: { model: claude-opus-5-5, effort: medium }
---

You are a read-only research agent.
`,
        );
        const forkAgents = yield* ForkDelegationAgents.make({
          agentsDir,
          storePath,
          skillRoots: [],
        });
        const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
        const claudeProvider: ServerProvider = {
          ...providerSnapshot({
            instanceId: claudeInstanceId,
            driver: ProviderDriverKind.make("claudeAgent"),
            model: "claude-opus-5-5",
          }),
          models: [
            {
              slug: "claude-opus-5-5",
              name: "Claude Opus 5.5",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "effort",
                    label: "Reasoning",
                    type: "select",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "medium", label: "Medium" },
                      { id: "high", label: "High" },
                    ],
                  },
                ],
              },
            },
          ],
        };
        const recordedCommand = yield* Ref.make<{
          readonly commandId?: CommandId;
          readonly modelSelection?: unknown;
        }>({});
        const parentScope: McpInvocationScope = {
          ...scope,
          thread: {
            ...scope.thread!,
            providerInstanceId: claudeInstanceId,
          },
        };
        const parentWithClaude = (subagents: ReadonlyArray<unknown>) =>
          ({
            ...parentProjection(subagents),
            thread: {
              ...parentProjection(subagents).thread,
              modelSelection: { instanceId: claudeInstanceId, model: "claude-opus-5-5" },
            },
            runs: [
              {
                ...parentProjection(subagents).runs[0],
                providerInstanceId: claudeInstanceId,
              },
            ],
          }) as unknown as OrchestrationV2ThreadProjection;
        const derivedChildId = yield* Ref.make<ThreadId | undefined>(undefined);
        const layerService = OrchestratorMcpService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
              Layer.mock(GitVcsDriver.GitVcsDriver)({}),
              Layer.succeed(ForkDelegationAgents.ForkDelegationAgents, forkAgents),
              Layer.mock(ThreadManagementService.ThreadManagementService)({
                hasReceipt: () => Effect.succeed(false),
                getThreadRecords: (threadId) =>
                  Effect.gen(function* () {
                    const currentChild = yield* Ref.get(derivedChildId);
                    if (threadId === parentThreadId) {
                      return parentWithClaude(
                        currentChild === undefined
                          ? []
                          : [
                              {
                                id: taskId,
                                threadId: parentThreadId,
                                origin: "app_owned",
                                childThreadId: currentChild,
                                providerInstanceId: claudeInstanceId,
                                model: "claude-opus-5-5",
                                status: "running",
                                result: null,
                              },
                            ],
                      );
                    }
                    return {
                      ...childProjection,
                      ...parentWithClaude([]),
                      thread: {
                        ...childProjection.thread,
                        ...parentWithClaude([]).thread,
                        id: threadId,
                      },
                    } as unknown as OrchestrationV2ThreadProjection;
                  }),
                dispatch: (command) =>
                  Effect.gen(function* () {
                    const cmd = command as {
                      readonly commandId: CommandId;
                      readonly modelSelection: unknown;
                    };
                    const nextChild = IdAllocator.derive.delegatedTaskThread({
                      commandId: cmd.commandId,
                    });
                    yield* Ref.set(recordedCommand, {
                      commandId: cmd.commandId,
                      modelSelection: cmd.modelSelection,
                    });
                    yield* Ref.set(derivedChildId, nextChild);
                    return {
                      sequence: 1,
                      storedEvents: [
                        {
                          event: {
                            type: "subagent.updated",
                            payload: {
                              id: taskId,
                              threadId: parentThreadId,
                              origin: "app_owned",
                              childThreadId: nextChild,
                              providerInstanceId: claudeInstanceId,
                              model: "claude-opus-5-5",
                              status: "running",
                              result: null,
                            },
                          },
                        },
                      ],
                    } as never;
                  }),
              }),
              ServerSettings.layerTest(),
              providerRegistryLayer([claudeProvider]),
              adapterRegistryLayer([claudeInstanceId]),
              Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
              Layer.mock(SecretRequests.SecretRequests)({}),
              layerServerConfig,
              Layer.mock(RemoteDelegation.RemoteDelegation)({}),
              layerDatabase,
              Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const capabilities = yield* service.capabilities(parentScope);
          assert.deepEqual(capabilities.agents, [
            {
              name: "researcher",
              description: "Read-only research.",
              roles: ["research", "review"],
              limits: ["read-only", "no-delegation"],
            },
          ]);

          const delegated = yield* service.delegateTask(parentScope, {
            task: "Inspect the codebase.",
            role: "research",
            mode: "async",
            clientRequestId: "fork-agent-role-research",
          });
          const command = yield* Ref.get(recordedCommand);
          assert.deepEqual(command.modelSelection, {
            instanceId: claudeInstanceId,
            model: "claude-opus-5-5",
            options: [{ id: "effort", value: "medium" }],
          });
          assert.isNotNull(delegated.childThreadId);
          const storedAgent = yield* forkAgents.forThread(delegated.childThreadId!);
          assert.equal(storedAgent?.name, "researcher");
          assert.deepEqual(storedAgent?.limits, ["read-only", "no-delegation"]);

          const childScope: McpInvocationScope = {
            ...parentScope,
            thread: {
              ...parentScope.thread!,
              threadId: delegated.childThreadId!,
            },
          };
          const failure = yield* Effect.flip(
            service.delegateTask(childScope, { task: "Try to delegate again." }),
          );
          assert.equal(failure.code, "invalid_request");
          assert.include(failure.message, "This agent cannot delegate.");
        }).pipe(Effect.provide(layerService));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  // fork: per-instance allowed delegation targets
  it.effect(
    "enforces allowedDelegationTargets on capabilities, local, inherited, agent-provider, and remote delegations",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-fork-delegation-targets-",
        });
        const agentsDir = path.join(tempDir, "agents");
        const storePath = path.join(tempDir, "fork", "delegation-agents.json");
        yield* fs.makeDirectory(agentsDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(agentsDir, "content.md"),
          `---
name: content
description: Content writing agent.
provider: antigravity
roles: [content]
limits: []
---

Write content.
`,
        );
        const forkAgents = yield* ForkDelegationAgents.make({
          agentsDir,
          storePath,
          skillRoots: [],
        });
        const claudeWorkId = ProviderInstanceId.make("claudeWork");
        const claudePersonalId = ProviderInstanceId.make("claudeAgent");
        const blockedAllId = ProviderInstanceId.make("codex");
        const providers: ReadonlyArray<ServerProvider> = [
          providerSnapshot({
            instanceId: claudeWorkId,
            driver: ProviderDriverKind.make("claudeAgent"),
            model: "claude-opus-5-5",
          }),
          providerSnapshot({
            instanceId: claudePersonalId,
            driver: ProviderDriverKind.make("claudeAgent"),
            model: "claude-opus-5-5",
          }),
          providerSnapshot({
            instanceId: antigravityInstanceId,
            driver: ProviderDriverKind.make("antigravity"),
            model: "gemini-4-neon",
          }),
          providerSnapshot({
            instanceId: blockedAllId,
            driver: ProviderDriverKind.make("codex"),
            model: "gpt-5.4",
          }),
        ];
        const remoteDelegateCalls = yield* Ref.make(0);
        const dispatchedTargets = yield* Ref.make<ReadonlyArray<ProviderInstanceId>>([]);
        const makeScope = (instanceId: ProviderInstanceId): McpInvocationScope => ({
          ...scope,
          thread: {
            ...scope.thread!,
            providerInstanceId: instanceId,
          },
        });
        const activeCallerInstance = yield* Ref.make<ProviderInstanceId>(claudeWorkId);
        const layerService = OrchestratorMcpService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
              Layer.mock(GitVcsDriver.GitVcsDriver)({}),
              Layer.succeed(ForkDelegationAgents.ForkDelegationAgents, forkAgents),
              Layer.mock(ThreadManagementService.ThreadManagementService)({
                hasReceipt: () => Effect.succeed(false),
                getThreadRecords: (threadId) =>
                  Effect.gen(function* () {
                    const callerId = yield* Ref.get(activeCallerInstance);
                    const model = callerId === blockedAllId ? "gpt-5.4" : "claude-opus-5-5";
                    if (threadId !== parentThreadId) {
                      return {
                        ...childProjection,
                        thread: {
                          ...childProjection.thread,
                          id: threadId,
                          modelSelection: { instanceId: callerId, model },
                        },
                      } as unknown as OrchestrationV2ThreadProjection;
                    }
                    return {
                      ...parentProjection([
                        {
                          id: taskId,
                          threadId: parentThreadId,
                          origin: "app_owned",
                          childThreadId,
                          providerInstanceId: callerId,
                          model,
                          status: "running",
                          result: null,
                        },
                      ]),
                      thread: {
                        ...parentProjection([]).thread,
                        modelSelection: { instanceId: callerId, model },
                      },
                      runs: [
                        {
                          ...parentProjection([]).runs[0],
                          providerInstanceId: callerId,
                        },
                      ],
                    } as unknown as OrchestrationV2ThreadProjection;
                  }),
                dispatch: (command) =>
                  Effect.gen(function* () {
                    const cmd = command as {
                      readonly modelSelection: { readonly instanceId: ProviderInstanceId };
                    };
                    yield* Ref.update(dispatchedTargets, (list) => [
                      ...list,
                      cmd.modelSelection.instanceId,
                    ]);
                    return {
                      sequence: 1,
                      storedEvents: [
                        {
                          event: {
                            type: "subagent.updated",
                            payload: {
                              id: taskId,
                              threadId: parentThreadId,
                              origin: "app_owned",
                              childThreadId,
                              providerInstanceId: cmd.modelSelection.instanceId,
                              model: "claude-opus-5-5",
                              status: "running",
                              result: null,
                            },
                          },
                        },
                      ],
                    } as never;
                  }),
              }),
              ServerSettings.layerTest({
                providerInstances: {
                  [claudeWorkId]: {
                    driver: ProviderDriverKind.make("claudeAgent"),
                    enabled: true,
                    allowedDelegationTargets: [claudeWorkId],
                  },
                  [claudePersonalId]: {
                    driver: ProviderDriverKind.make("claudeAgent"),
                    enabled: true,
                  },
                  [antigravityInstanceId]: {
                    driver: ProviderDriverKind.make("antigravity"),
                    enabled: true,
                  },
                  [blockedAllId]: {
                    driver: ProviderDriverKind.make("codex"),
                    enabled: true,
                    allowedDelegationTargets: [],
                  },
                },
              }),
              providerRegistryLayer(providers),
              adapterRegistryLayer([
                claudeWorkId,
                claudePersonalId,
                antigravityInstanceId,
                blockedAllId,
              ]),
              Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
              Layer.mock(SecretRequests.SecretRequests)({}),
              layerServerConfig,
              Layer.mock(RemoteDelegation.RemoteDelegation)({
                delegate: () =>
                  Ref.update(remoteDelegateCalls, (count) => count + 1).pipe(Effect.as({ taskId })),
              }),
              layerDatabase,
              Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const workScope = makeScope(claudeWorkId);

          // 1. Capabilities mark disallowed targets and keep allowed targets available.
          const capabilities = yield* service.capabilities(workScope);
          const byId = new Map(
            capabilities.providers.map((entry) => [entry.providerInstanceId, entry]),
          );
          assert.isTrue(byId.get(claudeWorkId)?.canRunChildTask);
          assert.deepEqual(byId.get(claudeWorkId)?.constraints, []);
          assert.isFalse(byId.get(claudePersonalId)?.canRunChildTask);
          assert.isFalse(byId.get(claudePersonalId)?.canRunCrossProviderChildTask);
          assert.deepEqual(byId.get(claudePersonalId)?.constraints, [
            "Not an allowed delegation target for this instance.",
          ]);
          assert.isFalse(byId.get(antigravityInstanceId)?.canRunChildTask);
          assert.deepEqual(byId.get(antigravityInstanceId)?.constraints, [
            "Not an allowed delegation target for this instance.",
          ]);

          // 2. Allowed explicit target succeeds.
          yield* service.delegateTask(workScope, {
            task: "Work task with explicit target.",
            target: { providerInstanceId: claudeWorkId },
            mode: "async",
            clientRequestId: "fork-targets-explicit-ok",
          });

          // 3. Inherited target (omitted target) succeeds when caller is in its own list.
          yield* service.delegateTask(workScope, {
            task: "Work task inheriting caller.",
            mode: "async",
            clientRequestId: "fork-targets-inherited-ok",
          });
          assert.deepEqual(yield* Ref.get(dispatchedTargets), [claudeWorkId, claudeWorkId]);

          // 4. Disallowed explicit target fails with invalid_request.
          const explicitBlocked = yield* Effect.flip(
            service.delegateTask(workScope, {
              task: "Cross into personal Claude.",
              target: { providerInstanceId: claudePersonalId },
              mode: "async",
              clientRequestId: "fork-targets-explicit-blocked",
            }),
          );
          assert.equal(explicitBlocked.code, "invalid_request");
          assert.equal(
            explicitBlocked.message,
            "This provider instance may delegate only to: claudeWork.",
          );

          // 5. Agent default provider outside the list fails with invalid_request.
          const agentBlocked = yield* Effect.flip(
            service.delegateTask(workScope, {
              task: "Use content agent targeting antigravity.",
              agent: "content",
              mode: "async",
              clientRequestId: "fork-targets-agent-blocked",
            }),
          );
          assert.equal(agentBlocked.code, "invalid_request");
          assert.equal(
            agentBlocked.message,
            "This provider instance may delegate only to: claudeWork.",
          );

          // 6. Remote delegation fails when the caller has a list.
          const remoteBlocked = yield* Effect.flip(
            service.delegateTask(workScope, {
              task: "Delegate to remote peer.",
              target: {
                environmentId: EnvironmentId.make("environment:remote-peer"),
                providerInstanceId: claudeWorkId,
              },
              mode: "async",
              clientRequestId: "fork-targets-remote-blocked",
            }),
          );
          assert.equal(remoteBlocked.code, "invalid_request");
          assert.equal(
            remoteBlocked.message,
            "This provider instance may delegate only to: claudeWork.",
          );
          assert.equal(yield* Ref.get(remoteDelegateCalls), 0);

          // 7. Empty list blocks even inherited self-delegation and marks all providers in capabilities.
          yield* Ref.set(activeCallerInstance, blockedAllId);
          const blockedScope = makeScope(blockedAllId);
          const blockedCaps = yield* service.capabilities(blockedScope);
          assert.isTrue(
            blockedCaps.providers.every(
              (entry) =>
                !entry.canRunChildTask &&
                entry.constraints.includes("Not an allowed delegation target for this instance."),
            ),
          );
          const emptyListBlocked = yield* Effect.flip(
            service.delegateTask(blockedScope, {
              task: "Try self-delegation when list is empty.",
              mode: "async",
              clientRequestId: "fork-targets-empty-blocked",
            }),
          );
          assert.equal(emptyListBlocked.code, "invalid_request");
          assert.equal(emptyListBlocked.message, "This provider instance cannot delegate.");
        }).pipe(Effect.provide(layerService));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  // fork: instance workspace guard
  it.effect(
    "refuses delegate_task and create_threads in a workspace the target instance denies",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const guarded = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-guard-" });
        const dispatched = yield* Ref.make(0);
        const layerDependencies = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            hasAcceptedReceipt: () => Effect.succeed(false),
            assertProviderInstanceEnabled: () => Effect.void,
            getThreadRecords: () => Effect.succeed(parentProjection([])),
            dispatch: () =>
              Ref.update(dispatched, (count) => count + 1).pipe(Effect.as({} as never)),
          }),
          ServerSettings.layerTest({
            providerInstances: {
              [codexInstanceId]: {
                driver: ProviderDriverKind.make("codex"),
                workspaceGuard: { deny: [guarded] },
              },
            },
          }),
          providerRegistryLayer([
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
            }),
          ]),
          adapterRegistryLayer([codexInstanceId]),
          Layer.mock(ProjectService.ProjectService)({
            getById: () =>
              Effect.succeedSome({ workspaceRoot: path.join(guarded, "app") } as never),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          layerServerConfig,
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          layerDatabase,
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        );
        const [delegated, created] = yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          return yield* Effect.all([
            service
              .delegateTask(scope, {
                task: "Summarize the diff.",
                mode: "async",
                clientRequestId: "fork-guard-delegate",
              })
              .pipe(Effect.flip),
            service
              .createThreads(scope, {
                threads: [{ prompt: "Summarize the diff." }],
                clientRequestId: "fork-guard-create",
              })
              .pipe(Effect.flip),
          ]);
        }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
        assert.equal(delegated.code, "invalid_request");
        assert.include(delegated.message, "Its workspace guard denies the folder");
        assert.equal(created.code, "invalid_request");
        assert.include(created.message, "Its workspace guard denies the folder");
        assert.equal(yield* Ref.get(dispatched), 0);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
