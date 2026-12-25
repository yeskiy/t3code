import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderAdapter,
  ProviderAdapterEvent,
  ProviderAdapterInterruptInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const pullRequest = { host: "github.com", repository: "pingdotgg/t3code", number: 1 };
const layerDatabase = SqlitePersistence.layerMemory;

const stopWithBackgroundWork = (input: {
  readonly command?: "thread.stop" | "run.interrupt";
  readonly scope?: "turn";
  readonly providerKeepsBackgroundWork: boolean;
  readonly settled?: boolean;
  /** The turn ended, but its checkpoint capture has not run, so commands see the run as waiting. */
  readonly awaitsCapture?: boolean;
  /** The turn ends after the Stop commits and before the provider gets the interrupt. */
  readonly endsBeforeInterrupt?: boolean;
  readonly sessionLostBeforeInterrupt?: boolean;
  readonly providerRunsNoBackgroundWork?: boolean;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("fork-turn-scoped-stop");
      const eventsByProviderThread = new Map<ProviderThreadId, Queue.Queue<ProviderAdapterEvent>>();
      const interrupts: Array<ProviderAdapterInterruptInput> = [];
      const runningTurns = new Map<ProviderTurnId, OrchestrationV2ProviderTurn>();
      const capabilities = {
        ...CodexProviderCapabilities,
        turns: {
          ...CodexProviderCapabilities.turns,
          interruptKeepsBackgroundWork: input.providerKeepsBackgroundWork,
        },
      };
      const adapter: ProviderAdapter["Service"] = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(capabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: (session) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            const events = yield* Queue.unbounded<ProviderAdapterEvent>();
            return {
              instanceId,
              driver,
              providerSessionId: session.providerSessionId,
              providerSession: {
                id: session.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "ready",
                cwd,
                model: modelSelection.model,
                capabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ...(input.providerRunsNoBackgroundWork === true
                ? { hasPendingBackgroundWorkForThread: () => Effect.succeed(false) }
                : {}),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:codex:${threadId}`),
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: session.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: { driver, nativeId: `native:${threadId}`, strength: "strong" },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  const providerTurn: OrchestrationV2ProviderTurn = {
                    id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                    providerThreadId: turn.providerThread.id,
                    nodeId: turn.rootNodeId,
                    runAttemptId: turn.attemptId,
                    nativeTurnRef: {
                      driver,
                      nativeId: `native:${turn.attemptId}`,
                      strength: "strong",
                    },
                    ordinal: turn.providerTurnOrdinal,
                    status: "running",
                    startedAt: now,
                    completedAt: null,
                  };
                  runningTurns.set(providerTurn.id, providerTurn);
                  eventsByProviderThread.set(turn.providerThread.id, events);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn,
                  });
                }),
              steerTurn: () => Effect.die("unused"),
              interruptTurn: (interrupt) =>
                Effect.gen(function* () {
                  interrupts.push(interrupt);
                  const providerTurn = runningTurns.get(interrupt.providerTurnId);
                  if (providerTurn === undefined) return;
                  runningTurns.delete(providerTurn.id);
                  const completedAt = yield* DateTime.now;
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: { ...providerTurn, status: "interrupted", completedAt },
                  });
                  yield* Queue.offer(events, {
                    type: "turn.terminal",
                    driver,
                    providerThreadId: providerTurn.providerThreadId,
                    providerTurnId: providerTurn.id,
                    runOrdinal: providerTurn.ordinal,
                    status: "interrupted",
                    failure: null,
                    threadDisposition: "reusable",
                    ...(interrupt.keepBackgroundWork === true
                      ? { backgroundWorkContinues: true }
                      : {}),
                  });
                }),
              respondToRuntimeRequest: () => Effect.die("unused"),
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };
      return yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const sink = yield* EventSink.EventSinkV2;
        const sql = yield* SqlClient.SqlClient;
        const threadId = ThreadId.make("thread:fork-turn-scoped-stop");
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:fork-turn-scoped-stop"),
          title: "Turn-scoped stop",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("watch"),
          threadId,
          ...pullRequest,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/1", source: "agent" },
        });
        const running = yield* watch(
          (event) =>
            event.type === "provider-turn.updated" &&
            event.threadId === threadId &&
            event.payload.status === "running",
        );
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("start"),
          threadId,
          messageId: MessageId.make("message:start"),
          text: "Start the dev server and review the change",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        yield* Fiber.join(running);
        const started = yield* orchestrator.getThreadProjection(threadId);
        const run = started.runs[0]!;
        const providerTurn = started.providerTurns[0]!;
        const devServerId = TurnItemId.make("turn-item:dev-server");
        const now = yield* DateTime.now;
        const nativeSubagentId = NodeId.make("node:native-subagent");
        const nativeSubagent = {
          origin: "provider_native",
          driver,
          providerInstanceId: instanceId,
          childThreadId: null,
          prompt: "Audit the last commits",
          result: null,
          status: "running",
          title: "Audit",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
        } as const;
        yield* sink.write({
          events: [
            {
              id: EventId.make("native-subagent"),
              type: "subagent.updated",
              threadId,
              runId: run.id,
              nodeId: nativeSubagentId,
              occurredAt: now,
              payload: {
                ...nativeSubagent,
                id: nativeSubagentId,
                threadId,
                runId: run.id,
                parentNodeId: run.rootNodeId!,
                createdBy: "agent",
                providerThreadId: providerTurn.providerThreadId,
                nativeTaskRef: { driver, nativeId: "native-subagent", strength: "strong" },
                model: null,
              },
            },
            {
              id: EventId.make("native-subagent-item"),
              type: "turn-item.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                ...nativeSubagent,
                id: TurnItemId.make("turn-item:native-subagent"),
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                nativeItemRef: { driver, nativeId: "native-subagent", strength: "strong" },
                parentItemId: null,
                ordinal: 101,
                type: "subagent",
                subagentId: nativeSubagentId,
              },
            },
            {
              id: EventId.make("dev-server"),
              type: "turn-item.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                id: devServerId,
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 100,
                status: "running",
                title: null,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                type: "command_execution",
                input: "vp run dev",
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("delegate"),
          parentThreadId: threadId,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          task: "Review the change",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          completionWake: "always",
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* worker.drain();

        const completeTurn = Effect.gen(function* () {
          const settled = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === run.id &&
              event.payload.status === "completed",
          );
          const events = eventsByProviderThread.get(providerTurn.providerThreadId)!;
          runningTurns.delete(providerTurn.id);
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...providerTurn, status: "completed", completedAt: now },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: providerTurn.providerThreadId,
            providerTurnId: providerTurn.id,
            runOrdinal: run.ordinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(settled);
        });
        if (input.awaitsCapture === true) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("queue"),
            threadId,
            messageId: MessageId.make("message:queued"),
            text: "Then deploy it",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("report"),
            threadId,
            messageId: MessageId.make("message:report"),
            text: "The build finished.",
            notification: {
              source: { kind: "command" },
              outcome: "completed",
              summary: "Build finished",
            },
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "provider",
          });
        }

        if (input.settled === true || input.awaitsCapture === true) {
          yield* completeTurn;
          if (input.settled === true) yield* worker.drain();
        }
        const pendingCaptures = yield* sql<{ readonly effect_type: string }>`
          SELECT effect_type FROM orchestration_v2_effect_outbox
          WHERE effect_type = 'checkpoint.capture' AND status = 'pending'
            AND thread_id = ${threadId}
        `;
        assert.lengthOf(pendingCaptures, input.awaitsCapture === true ? 1 : 0);

        if ((input.command ?? "thread.stop") === "thread.stop") {
          yield* orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make("stop"),
            threadId,
            ...(input.scope === undefined ? {} : { scope: input.scope }),
          });
        } else {
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop"),
            threadId,
            runId: run.id,
            holdQueue: true,
            ...(input.scope === undefined ? {} : { scope: input.scope }),
          });
        }
        if (input.endsBeforeInterrupt === true) yield* completeTurn;
        if (input.sessionLostBeforeInterrupt === true) {
          const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const ended = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === run.id &&
              (event.payload.status === "failed" || event.payload.status === "interrupted"),
          );
          // The delegated task runs on the same shared session, so its run also ends.
          const delegatedEnded = yield* watch(
            (event) =>
              event.type === "turn-item.updated" &&
              event.payload.type === "subagent" &&
              event.payload.status !== "running",
          );
          yield* sessions.release({
            providerSessionId: started.providerThreads[0]!.providerSessionId!,
            reason: "runtime_error",
          });
          yield* Fiber.join(ended);
          yield* Fiber.join(delegatedEnded);
          // Ignore the stream-exit cleanup interrupt triggered by session release itself.
          interrupts.length = 0;
        }
        yield* worker.drain();

        const after = yield* orchestrator.getThreadProjection(threadId);
        const stopEffects = yield* sql<{ readonly effect_type: string }>`
          SELECT effect_type FROM orchestration_v2_effect_outbox WHERE command_id = 'stop'
        `;
        return {
          interrupt: interrupts
            .filter((interrupt) => interrupt.providerThread.id === providerTurn.providerThreadId)
            .map(({ keepBackgroundWork, requestRuntimeRestart }) => ({
              keepBackgroundWork,
              requestRuntimeRestart,
            })),
          run: after.runs[0]?.status,
          stopShown: after.turnItems.some((item) => item.type === "run_interrupt_request"),
          queue: after.runs
            .filter((queued) => queued.id !== run.id)
            .map(({ status, queueHeld }) => ({ status, queueHeld })),
          nativeSubagent: after.subagents.find((task) => task.id === nativeSubagentId)?.status,
          devServer: after.turnItems.find((item) => item.id === devServerId)?.status,
          watched: (after.thread.pullRequests ?? []).some((link) => link.watch !== undefined),
          stopsDelegatedTasks: stopEffects.some(
            (row) => row.effect_type === "delegated-tasks.stop",
          ),
          delegatedWake:
            after.subagents.find((task) => task.origin === "app_owned")?.completionDelivery
              ?.state ?? null,
          delegatedItem: after.turnItems.find(
            (item) => item.type === "subagent" && item.origin === "app_owned",
          )?.status,
        };
      }).pipe(
        Effect.provide(
          Layer.merge(
            layerDatabase,
            ProviderReplayHarness.layerWithRegistry(
              { name: "fork-turn-scoped-stop" },
              ProviderAdapterRegistry.layerSingle(adapter),
              { databaseLayer: layerDatabase, runEffectWorker: false },
            ),
          ),
        ),
      );
    }),
  );

it.effect.each(["thread.stop", "run.interrupt"] as const)(
  "a turn-scoped %s ends only the turn when its provider keeps background work",
  (command) =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* stopWithBackgroundWork({
          command,
          scope: "turn",
          providerKeepsBackgroundWork: true,
        }),
        {
          interrupt: [{ keepBackgroundWork: true, requestRuntimeRestart: undefined }],
          run: "interrupted",
          stopShown: true,
          queue: [],
          nativeSubagent: "running",
          devServer: "running",
          watched: true,
          stopsDelegatedTasks: false,
          delegatedWake: null,
          delegatedItem: "running",
        },
      );
    }),
);

it.effect(
  "a turn-scoped Stop keeps delegated tasks and watches when its provider ends background work",
  () =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* stopWithBackgroundWork({ scope: "turn", providerKeepsBackgroundWork: false }),
        {
          interrupt: [{ keepBackgroundWork: undefined, requestRuntimeRestart: true }],
          run: "interrupted",
          stopShown: true,
          queue: [],
          nativeSubagent: "interrupted",
          devServer: "interrupted",
          watched: true,
          stopsDelegatedTasks: false,
          delegatedWake: null,
          delegatedItem: "running",
        },
      );
    }),
);

it.effect("a Stop without a scope still ends everything", () =>
  Effect.gen(function* () {
    assert.deepEqual(yield* stopWithBackgroundWork({ providerKeepsBackgroundWork: true }), {
      interrupt: [{ keepBackgroundWork: undefined, requestRuntimeRestart: true }],
      run: "interrupted",
      stopShown: true,
      queue: [],
      nativeSubagent: "interrupted",
      devServer: "interrupted",
      watched: false,
      stopsDelegatedTasks: true,
      delegatedWake: "disposed",
      delegatedItem: "interrupted",
    });
  }),
);

it.effect("a turn-scoped Stop ends the background work of a provider session that died", () =>
  Effect.gen(function* () {
    const stopped = yield* stopWithBackgroundWork({
      scope: "turn",
      providerKeepsBackgroundWork: true,
      sessionLostBeforeInterrupt: true,
    });
    assert.deepEqual(stopped.interrupt, []);
    assert.equal(stopped.devServer, "interrupted");
    assert.isTrue(stopped.watched);
    assert.isFalse(stopped.stopsDelegatedTasks);
    // The dead session fails the delegated task and delivers its result. A Stop would
    // mark it interrupted and dispose its wake.
    assert.equal(stopped.delegatedItem, "failed");
    assert.equal(stopped.delegatedWake, "claimed");
  }),
);

it.effect("a turn-scoped Stop ends the background work its provider no longer runs", () =>
  Effect.gen(function* () {
    const stopped = yield* stopWithBackgroundWork({
      scope: "turn",
      providerKeepsBackgroundWork: true,
      providerRunsNoBackgroundWork: true,
    });
    assert.deepEqual(stopped.interrupt, [
      { keepBackgroundWork: true, requestRuntimeRestart: undefined },
    ]);
    assert.equal(stopped.devServer, "interrupted");
    assert.isTrue(stopped.watched);
    assert.isFalse(stopped.stopsDelegatedTasks);
    assert.equal(stopped.delegatedItem, "running");
  }),
);

it.effect.each([
  { command: "thread.stop", phase: { settled: true } },
  { command: "run.interrupt", phase: { settled: true } },
  { command: "thread.stop", phase: { awaitsCapture: true } },
  { command: "run.interrupt", phase: { awaitsCapture: true } },
] as const)("a turn-scoped $command after the turn ended ends nothing: $phase", (input) =>
  Effect.gen(function* () {
    const { command, phase } = input;
    assert.deepEqual(
      yield* stopWithBackgroundWork({
        command,
        scope: "turn",
        providerKeepsBackgroundWork: true,
        ...phase,
      }),
      {
        interrupt: [],
        run: "completed",
        stopShown: false,
        queue:
          "awaitsCapture" in phase
            ? [
                { status: "queued", queueHeld: true },
                { status: "queued", queueHeld: true },
              ]
            : [],
        nativeSubagent: "running",
        devServer: "running",
        watched: true,
        stopsDelegatedTasks: false,
        delegatedWake: null,
        delegatedItem: "running",
      },
    );
  }),
);

it.effect.each([true, false])(
  "a turn-scoped Stop keeps background work when the turn ends before the interrupt: %s",
  (providerKeepsBackgroundWork) =>
    Effect.gen(function* () {
      const stopped = yield* stopWithBackgroundWork({
        scope: "turn",
        providerKeepsBackgroundWork,
        endsBeforeInterrupt: true,
      });
      assert.deepEqual(stopped.interrupt, []);
      // The Stop was accepted while the turn ran, so the run records it.
      assert.equal(stopped.run, "interrupted");
      assert.equal(stopped.nativeSubagent, "running");
      assert.equal(stopped.devServer, "running");
      assert.isTrue(stopped.watched);
      assert.equal(stopped.delegatedItem, "running");
    }),
);

it.effect.each([{ settled: true }, { awaitsCapture: true }] as const)(
  "a Stop without a scope after the turn ended ends the background work: %j",
  (phase) =>
    Effect.gen(function* () {
      const stopped = yield* stopWithBackgroundWork({
        providerKeepsBackgroundWork: true,
        ...phase,
      });
      assert.deepEqual(stopped.interrupt, [
        { keepBackgroundWork: undefined, requestRuntimeRestart: true },
      ]);
      assert.equal(stopped.nativeSubagent, "interrupted");
      assert.equal(stopped.devServer, "interrupted");
      assert.isFalse(stopped.watched);
      assert.isTrue(stopped.stopsDelegatedTasks);
      assert.equal(stopped.delegatedItem, "interrupted");
    }),
);
