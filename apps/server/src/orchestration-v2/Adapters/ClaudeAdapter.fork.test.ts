// fork: Claude adapter fork scenarios on the upstream fake Claude query runner.
import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import type { ForkClaudeLaunchResolver } from "../../fork/instanceLaunch/ForkClaudeLaunch.ts";
import { FORK_DELEGATE_ONLY_BULLET } from "../../fork/instanceLaunch/forkOrchestrationInstructions.ts";
import {
  needsFreshClaudeSession,
  withReplacedClaudeSession,
} from "../../fork/rewind/claudeSessionHistory.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";

const layerAdapterTest = AdapterHarness.testLayer();
const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CLAUDE_TEST_MODEL_SELECTION: ModelSelection = {
  instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
};
const CLAUDE_TEST_RESTART_MODEL_SELECTION: ModelSelection = {
  ...CLAUDE_TEST_MODEL_SELECTION,
  model: "claude-haiku-4-5-20251001",
  options: [{ id: "thinking", value: false }],
};
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const WAKE_NATIVE_SESSION = "native-thread-claude-wake";
const WAKE_TASK_ID = "bdqirlcyw";
const WAKE_TOOL_USE_ID = "toolu_01Rs6JNNf5SqHRxpq5DeJHrW";
const WAKE_TASK_DESCRIPTION = "Background sleep test";
const WAKE_SUMMARY = 'Background command "Background sleep test" completed (exit code 0)';

const claudeSdkFrame = (frame: Record<string, unknown>): SDKMessage =>
  frame as unknown as SDKMessage;
const frameUsage = {
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
};
const assistantFrame = (input: {
  readonly uuid: string;
  readonly text: string;
  readonly parentToolUseId?: string | null;
}) =>
  claudeSdkFrame({
    type: "assistant",
    message: {
      model: "claude-sonnet-4-6",
      id: `msg_${input.uuid}`,
      type: "message",
      role: "assistant",
      content: [{ type: "text", text: input.text }],
      stop_reason: null,
      stop_sequence: null,
      usage: frameUsage,
    },
    parent_tool_use_id: input.parentToolUseId ?? null,
    uuid: input.uuid,
    session_id: WAKE_NATIVE_SESSION,
  });
const makeAssistantTextFrame = (input: { readonly uuid: string; readonly text: string }) =>
  assistantFrame(input);
const makeAssistantErrorFrame = (input: {
  readonly uuid: string;
  readonly error: undefined;
  readonly parentToolUseId?: string | null;
}) =>
  assistantFrame({
    uuid: input.uuid,
    text: "Claude could not complete this request.",
    parentToolUseId: input.parentToolUseId ?? null,
  });
const makeResultFrame = (input: {
  readonly uuid: string;
  readonly result: string;
  readonly numTurns?: number;
  readonly subtype?: string;
  readonly isError?: boolean;
  readonly errors?: ReadonlyArray<string>;
  readonly terminalReason?: SDKResultMessage["terminal_reason"];
}) =>
  claudeSdkFrame({
    type: "result",
    subtype: input.subtype ?? "success",
    duration_ms: 10,
    duration_api_ms: 10,
    is_error: input.isError ?? false,
    num_turns: input.numTurns ?? 1,
    result: input.result,
    stop_reason: "end_turn",
    total_cost_usd: 0,
    usage: frameUsage,
    modelUsage: {},
    permission_denials: [],
    uuid: input.uuid,
    session_id: WAKE_NATIVE_SESSION,
    ...(input.errors === undefined ? {} : { errors: input.errors }),
    terminal_reason: input.terminalReason ?? "completed",
  });
const wakeTaskStarted = claudeSdkFrame({
  type: "system",
  subtype: "task_started",
  task_id: WAKE_TASK_ID,
  tool_use_id: WAKE_TOOL_USE_ID,
  description: WAKE_TASK_DESCRIPTION,
  is_backgrounded: true,
  task_type: "local_bash",
  uuid: "00000000-0000-4000-8000-000000000101",
  session_id: WAKE_NATIVE_SESSION,
});
const turnOneResult = makeResultFrame({
  uuid: "00000000-0000-4000-8000-000000000102",
  result: "Kicked off the build in the background.",
});
const wakeNotification = claudeSdkFrame({
  type: "system",
  subtype: "task_notification",
  task_id: WAKE_TASK_ID,
  tool_use_id: WAKE_TOOL_USE_ID,
  status: "completed",
  output_file: `/tmp/claude-replay/tasks/${WAKE_TASK_ID}.output`,
  summary: WAKE_SUMMARY,
  uuid: "00000000-0000-4000-8000-000000000103",
  session_id: WAKE_NATIVE_SESSION,
});
const wakeAssistant = makeAssistantTextFrame({
  uuid: "00000000-0000-4000-8000-000000000107",
  text: "WAKE_DONE",
});
const wakeTurnInit = claudeSdkFrame({
  type: "system",
  subtype: "init",
  uuid: "00000000-0000-4000-8000-000000000110",
  session_id: WAKE_NATIVE_SESSION,
});
const wakeResult = claudeSdkFrame({
  ...(makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000104",
    result: "WAKE_DONE",
  }) as unknown as Record<string, unknown>),
  origin: { kind: "task-notification" },
});

const yieldTicks = (ticks: number): Effect.Effect<void> =>
  Effect.forEach(Array.from({ length: ticks }), () => Effect.yieldNow, { discard: true });

type RunnerError = ClaudeAdapter.ClaudeAgentSdkQueryRunnerError;
type TerminalEvent = Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }>;
type SubagentEvent = Extract<ProviderAdapter.ProviderAdapterEvent, { type: "subagent.updated" }>;
type TurnItemEvent = Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn_item.updated" }>;

interface ForkClaudeHarnessOptions {
  /** Runs on each close of the CLI process, which then ends its stream. Without it, close keeps the stream. */
  readonly close?: Effect.Effect<void>;
  readonly interrupt?: Effect.Effect<void, RunnerError>;
  readonly interruptKeepingBackgroundWork?: Effect.Effect<void, RunnerError>;
  readonly stopTask?: (taskId: string) => Effect.Effect<void, RunnerError>;
  readonly backgroundTasks?: (toolUseId: string) => Effect.Effect<boolean, RunnerError>;
  readonly mcp?: Pick<ClaudeAdapter.ClaudeAgentSdkQuerySession, "mcpServerStatus"> &
    Partial<Pick<ClaudeAdapter.ClaudeAgentSdkQuerySession, "reconnectMcpServer">>;
  readonly environment?: NodeJS.ProcessEnv;
  readonly allocateSessionId?: Effect.Effect<string>;
  readonly forkClaudeLaunch?: ForkClaudeLaunchResolver;
}

interface ForkTurnInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy;
}

const makeForkClaudeHarness = Effect.fn("ClaudeAdapter.fork.test.makeHarness")(function* (
  options: ForkClaudeHarnessOptions = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const changes = yield* PubSub.unbounded<void>();
  const notify = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const until = (predicate: () => boolean): Effect.Effect<void> =>
    Effect.scoped(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const wait: Effect.Effect<void> = Effect.suspend(() =>
          predicate() ? Effect.void : PubSub.take(subscription).pipe(Effect.andThen(wait)),
        );
        yield* wait;
      }),
    );
  const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
  const continuationReceipts =
    yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
  const terminalReceipts = yield* Queue.unbounded<TerminalEvent>();
  const subagentReceipts = yield* Queue.unbounded<SubagentEvent>();
  const systemNoticeReceipts = yield* Queue.unbounded<TurnItemEvent>();

  const fake = yield* makeFakeClaudeQueryRunner({
    sessionId: WAKE_NATIVE_SESSION,
    manual: true,
    closeEndsStream: options.close !== undefined,
    onOffer: () => notify,
    ...(options.allocateSessionId === undefined
      ? {}
      : { allocateSessionId: options.allocateSessionId }),
    ...(options.backgroundTasks === undefined
      ? {}
      : { onBackgroundTasks: (toolUseId: string) => options.backgroundTasks!(toolUseId) }),
    ...(options.stopTask === undefined
      ? {}
      : { onStopTask: (taskId: string) => options.stopTask!(taskId) }),
    ...(options.interrupt === undefined ? {} : { onInterrupt: () => options.interrupt! }),
    ...(options.close === undefined ? {} : { onClose: () => options.close! }),
    ...(options.mcp === undefined ? {} : { mcp: { mcpServerStatus: options.mcp.mcpServerStatus } }),
  });
  const runner: ClaudeAdapter.ClaudeAgentSdkQueryRunnerShape = {
    ...fake.runner,
    open: (input) =>
      fake.runner.open(input).pipe(
        Effect.map((session) => ({
          ...session,
          ...(options.mcp?.reconnectMcpServer === undefined
            ? {}
            : { reconnectMcpServer: options.mcp.reconnectMcpServer }),
          ...(options.interruptKeepingBackgroundWork === undefined
            ? {}
            : { interruptKeepingBackgroundWork: options.interruptKeepingBackgroundWork }),
        })),
      ),
  };
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    settings: DEFAULT_CLAUDE_SETTINGS,
    environment: options.environment ?? {},
    attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-fork-" }),
    fileSystem,
    path: yield* Path.Path,
    random: yield* SecureRandom.SecureRandom,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    queryRunner: runner,
    resolveSettings: async () => ({ effective: {}, provenance: {}, sources: [] }),
    ...(options.forkClaudeLaunch === undefined
      ? {}
      : { forkClaudeLaunch: options.forkClaudeLaunch }),
    continuationRequests: {
      offer: (request) =>
        Effect.sync(() => void continuationRequests.push(request)).pipe(
          Effect.andThen(Queue.offer(continuationReceipts, request)),
          Effect.andThen(notify),
        ),
    },
  });
  const threadId = ThreadId.make("thread-claude-wake");
  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
  });
  const thread = yield* harness.ensureThread({
    threadId,
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
  });

  const route = (event: ProviderAdapter.ProviderAdapterEvent): Effect.Effect<void> =>
    event.type === "turn.terminal"
      ? Queue.offer(terminalReceipts, event).pipe(Effect.asVoid)
      : event.type === "subagent.updated"
        ? Queue.offer(subagentReceipts, event).pipe(Effect.asVoid)
        : event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
          ? Queue.offer(systemNoticeReceipts, event).pipe(Effect.asVoid)
          : Effect.void;
  const pump = (seen: number): Effect.Effect<void, AdapterHarness.AdapterHarnessWaitError> =>
    harness
      .awaitMatchingEvent(() => harness.events().length > seen)
      .pipe(
        Effect.flatMap(() => {
          const all = harness.events();
          return Effect.forEach(all.slice(seen), route, { discard: true }).pipe(
            Effect.andThen(notify),
            Effect.andThen(pump(all.length)),
          );
        }),
      );
  yield* pump(0).pipe(Effect.ignore, Effect.forkScoped);

  const terminalEvents = () => harness.terminals();
  const turnInput = (input: ForkTurnInput): ProviderAdapter.ProviderAdapterTurnInput => ({
    appThread: { ...thread.appThread, activeProviderThreadId: input.providerThread.id },
    threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: [],
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  });

  return {
    harness,
    runtime: harness.session,
    claude: fake.controller,
    threadId,
    providerThread: thread.currentProviderThread(),
    turnInput,
    offer: (message: SDKMessage) => fake.controller.emit(message),
    offerAll: (messages: ReadonlyArray<SDKMessage>) => fake.controller.emitAll(messages),
    offerAndWait: (message: SDKMessage) => fake.controller.emitAndWait(message),
    get events() {
      return harness.events();
    },
    get offeredMessages() {
      return fake.controller.offers();
    },
    promptUuid: fake.controller.promptUuid,
    getOpenedOptions: fake.controller.latestOptions,
    lastProviderTurn: (): OrchestrationV2ProviderTurn =>
      harness.eventsOf("provider_turn.updated").at(-1)!.providerTurn,
    continuationRequests,
    continuationReceipts,
    terminalReceipts,
    subagentReceipts,
    systemNoticeReceipts,
    terminalEvents,
    hasPendingBackgroundWork: harness.session.hasPendingBackgroundWork!,
    until,
    awaitTerminal: (count: number) => until(() => terminalEvents().length >= count),
    awaitContinuation: (count: number) => until(() => continuationRequests.length >= count),
  };
});

describe("ClaudeAdapter fork launch", () => {
  const appendOf = (options: ClaudeAdapter.ClaudeAgentSdkQueryOptions | undefined) =>
    typeof options?.systemPrompt === "object" && "append" in options.systemPrompt
      ? (options.systemPrompt.append ?? "")
      : "";

  it("applies the fork launch: merged MCP file, tool limits, and agent text", () => {
    const options = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "fork-launch-thread",
      resume: false,
      cwd: "/workspace",
      settings: {
        ...DEFAULT_CLAUDE_SETTINGS,
        launchArgs: "--mcp-config old.json --disallowedTools Agent",
      },
      forkLaunch: {
        mcpConfigPath: "C:/state/fork/mcp/claudeAgent.json",
        disallowedTools: ["Agent"],
        appendText: "AGENT TEXT",
        nativeAgentOff: true,
      },
    });
    assert.equal(options.extraArgs?.["mcp-config"], "C:/state/fork/mcp/claudeAgent.json");
    assert.isUndefined(options.extraArgs?.disallowedTools);
    assert.deepEqual(options.disallowedTools, ["Agent"]);
    assert.include(appendOf(options), "AGENT TEXT");
  });

  it("swaps the native subagent bullet when forkLaunch marks native Agent off", () => {
    const mcpServers = { "t3-code": { type: "http" as const, url: "http://127.0.0.1/mcp" } };
    const offAppend = appendOf(
      ClaudeAdapter.makeClaudeQueryOptions({
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        nativeThreadId: "fork-delegate-only-off",
        resume: false,
        cwd: "/workspace",
        mcpServers,
        forkLaunch: { nativeAgentOff: true },
      }),
    );
    assert.include(offAppend, FORK_DELEGATE_ONLY_BULLET);
    assert.notInclude(offAppend, "Claude `Agent`");

    const defaultAppend = appendOf(
      ClaudeAdapter.makeClaudeQueryOptions({
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        nativeThreadId: "fork-delegate-only-default",
        resume: false,
        cwd: "/workspace",
        mcpServers,
      }),
    );
    assert.include(defaultAppend, "Claude `Agent`");
    assert.notInclude(defaultAppend, FORK_DELEGATE_ONLY_BULLET);
  });

  it.effect("passes forkAgent parts through forkClaudeLaunch into Claude query options", () =>
    Effect.gen(function* () {
      const harness = yield* makeForkClaudeHarness({
        forkClaudeLaunch: {
          resolve: ({ agent }) =>
            Effect.succeed({
              ...(agent === undefined
                ? {}
                : { appendText: agent.appendText, disallowedTools: [...agent.disallowedTools] }),
              nativeAgentOff: false,
            }),
        },
      });
      yield* harness.runtime.startTurn({
        ...harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-fork-agent"),
          text: "Inspect.",
        }),
        forkAgent: {
          name: "researcher",
          limits: ["read-only", "no-delegation"],
          instructions: "## T3 agent: researcher\n\nInspect only.",
        },
      });
      const options = harness.getOpenedOptions();
      assert.deepEqual(options?.disallowedTools, ["Write", "Edit", "NotebookEdit", "Agent"]);
      assert.include(appendOf(options), "## T3 agent: researcher\n\nInspect only.");
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});

describe("ClaudeAdapter fork background work and rewind", () => {
  describe("moveToolCallToBackground", () => {
    it.effect("moves one running foreground Bash call through backgroundTasks", () =>
      Effect.gen(function* () {
        const backgroundCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          backgroundTasks: (toolUseId) =>
            Effect.sync(() => {
              backgroundCalls.push(toolUseId);
              return toolUseId === "toolu_bash_1";
            }),
        });
        const moveToolCallToBackground = harness.runtime.moveToolCallToBackground;
        assert.isDefined(moveToolCallToBackground);
        if (moveToolCallToBackground === undefined) return;
        const input = harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-move-to-background"),
          text: "Run the slow command in the foreground.",
        });
        yield* harness.runtime.startTurn(input);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "assistant",
            uuid: "00000000-0000-4000-8000-000000038001",
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            message: {
              id: "msg_move_to_background_bash",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [
                {
                  type: "tool_use",
                  id: "toolu_bash_1",
                  name: "Bash",
                  input: { command: "sleep 1800" },
                },
              ],
            },
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-move-to-background-bash",
            tool_use_id: "toolu_bash_1",
            description: "Slow command",
            is_backgrounded: false,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000038002",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );

        const moved = yield* moveToolCallToBackground({
          providerThread: harness.providerThread,
          nativeItemId: "toolu_bash_1",
        });
        assert.isTrue(moved);
        assert.deepStrictEqual(backgroundCalls, ["toolu_bash_1"]);

        const missing = yield* moveToolCallToBackground({
          providerThread: harness.providerThread,
          nativeItemId: "toolu_missing",
        });
        assert.isFalse(missing);
        assert.deepStrictEqual(backgroundCalls, ["toolu_bash_1", "toolu_missing"]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    it.effect("classifies a Windows PowerShell tool_use as command_execution and moves it", () =>
      Effect.gen(function* () {
        const backgroundCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          backgroundTasks: (toolUseId) =>
            Effect.sync(() => {
              backgroundCalls.push(toolUseId);
              return toolUseId === "toolu_ps_1";
            }),
        });
        const moveToolCallToBackground = harness.runtime.moveToolCallToBackground;
        assert.isDefined(moveToolCallToBackground);
        if (moveToolCallToBackground === undefined) return;
        const input = harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-move-powershell"),
          text: "Run a slow PowerShell command in the foreground.",
        });
        yield* harness.runtime.startTurn(input);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "assistant",
            uuid: "00000000-0000-4000-8000-000000038011",
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            message: {
              id: "msg_move_to_background_ps",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [
                {
                  type: "tool_use",
                  id: "toolu_ps_1",
                  name: "PowerShell",
                  input: { command: "ping -n 601 127.0.0.1 > $null" },
                },
              ],
            },
          }),
        );
        yield* harness.until(() =>
          harness.events.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === "toolu_ps_1",
          ),
        );
        const psItem = harness.events.find(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "toolu_ps_1",
        );
        assert.isDefined(psItem);
        assert.equal(
          psItem?.type === "turn_item.updated" ? psItem.turnItem.type : null,
          "command_execution",
        );

        const moved = yield* moveToolCallToBackground({
          providerThread: harness.providerThread,
          nativeItemId: "toolu_ps_1",
        });
        assert.isTrue(moved);
        assert.deepStrictEqual(backgroundCalls, ["toolu_ps_1"]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    it.effect("moves a foreground subagent row by its task id", () =>
      Effect.gen(function* () {
        const backgroundCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          backgroundTasks: (toolUseId) =>
            Effect.sync(() => {
              backgroundCalls.push(toolUseId);
              return true;
            }),
        });
        const moveToolCallToBackground = harness.runtime.moveToolCallToBackground;
        assert.isDefined(moveToolCallToBackground);
        if (moveToolCallToBackground === undefined) return;
        yield* harness.runtime.startTurn(
          harness.turnInput({
            providerThread: harness.providerThread,
            attemptId: RunAttemptId.make("attempt-claude-move-subagent"),
            text: "Audit in the foreground.",
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-move-subagent",
            tool_use_id: "toolu_agent_1",
            description: "Audit recent commits",
            subagent_type: "general-purpose",
            is_backgrounded: false,
            task_type: "local_agent",
            prompt: "Audit the last five commits.",
            uuid: "00000000-0000-4000-8000-000000038003",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );

        const moved = yield* moveToolCallToBackground({
          providerThread: harness.providerThread,
          nativeItemId: "task-move-subagent",
        });
        assert.isTrue(moved);
        assert.deepStrictEqual(backgroundCalls, ["toolu_agent_1"]);

        yield* harness.until(() =>
          harness.events.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "subagent" &&
              event.turnItem.nativeItemRef?.nativeId === "task-move-subagent" &&
              event.turnItem.backgrounded === true,
          ),
        );

        // Once moved, a second request returns false without calling the SDK again.
        const second = yield* moveToolCallToBackground({
          providerThread: harness.providerThread,
          nativeItemId: "task-move-subagent",
        });
        assert.isFalse(second);
        assert.deepStrictEqual(backgroundCalls, ["toolu_agent_1"]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    it.effect("marks an async-started subagent backgrounded and refuses moving it again", () =>
      Effect.gen(function* () {
        const backgroundCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          backgroundTasks: (toolUseId) =>
            Effect.sync(() => {
              backgroundCalls.push(toolUseId);
              return true;
            }),
        });
        const moveToolCallToBackground = harness.runtime.moveToolCallToBackground;
        assert.isDefined(moveToolCallToBackground);
        if (moveToolCallToBackground === undefined) return;
        yield* harness.runtime.startTurn(
          harness.turnInput({
            providerThread: harness.providerThread,
            attemptId: RunAttemptId.make("attempt-claude-bg-subagent"),
            text: "Run an async subagent.",
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-bg-subagent",
            tool_use_id: "toolu_bg_agent_1",
            description: "Async wait",
            subagent_type: "general-purpose",
            is_backgrounded: true,
            task_type: "local_agent",
            prompt: "Wait in the background.",
            uuid: "00000000-0000-4000-8000-000000038004",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );

        yield* harness.until(() =>
          harness.events.some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "subagent" &&
              event.turnItem.nativeItemRef?.nativeId === "task-bg-subagent" &&
              event.turnItem.backgrounded === true,
          ),
        );

        const moved = yield* moveToolCallToBackground({
          providerThread: harness.providerThread,
          nativeItemId: "task-bg-subagent",
        });
        assert.isFalse(moved);
        assert.deepStrictEqual(backgroundCalls, []);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    it.effect(
      "marks a foreground subagent backgrounded on task_updated patch.is_backgrounded",
      () =>
        Effect.gen(function* () {
          const harness = yield* makeForkClaudeHarness({});
          yield* harness.runtime.startTurn(
            harness.turnInput({
              providerThread: harness.providerThread,
              attemptId: RunAttemptId.make("attempt-claude-task-updated-bg"),
              text: "Run a foreground subagent.",
            }),
          );
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: "task-fg-to-bg",
              tool_use_id: "toolu_fg_to_bg_1",
              description: "Foreground then background",
              subagent_type: "general-purpose",
              is_backgrounded: false,
              task_type: "local_agent",
              prompt: "Wait.",
              uuid: "00000000-0000-4000-8000-000000038005",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
          yield* harness.offerAndWait(
            claudeSdkFrame({
              type: "system",
              subtype: "task_updated",
              task_id: "task-fg-to-bg",
              patch: { is_backgrounded: true },
              uuid: "00000000-0000-4000-8000-000000038006",
              session_id: WAKE_NATIVE_SESSION,
            }),
          );

          yield* harness.until(() =>
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "subagent" &&
                event.turnItem.nativeItemRef?.nativeId === "task-fg-to-bg" &&
                event.turnItem.backgrounded === true,
            ),
          );
        }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    it.effect("moves and stops a foreground PowerShell command running inside a subagent", () =>
      Effect.gen(function* () {
        const backgroundCalls: Array<string> = [];
        const stopCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          backgroundTasks: (toolUseId) =>
            Effect.sync(() => {
              backgroundCalls.push(toolUseId);
              return toolUseId === "toolu_inner_ps_1";
            }),
          stopTask: (taskId) =>
            Effect.sync(() => {
              stopCalls.push(taskId);
            }),
        });
        const moveToolCallToBackground = harness.runtime.moveToolCallToBackground;
        const stopToolCall = harness.runtime.stopToolCall;
        assert.isDefined(moveToolCallToBackground);
        assert.isDefined(stopToolCall);
        if (moveToolCallToBackground === undefined || stopToolCall === undefined) return;
        yield* harness.runtime.startTurn(
          harness.turnInput({
            providerThread: harness.providerThread,
            attemptId: RunAttemptId.make("attempt-claude-inner-ps"),
            text: "Start a subagent with a foreground ping.",
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-parent-subagent",
            tool_use_id: "toolu_parent_agent",
            description: "Run ping wait",
            subagent_type: "general-purpose",
            is_backgrounded: true,
            task_type: "local_agent",
            prompt: "Run ping.",
            uuid: "00000000-0000-4000-8000-000000038007",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "assistant",
            uuid: "00000000-0000-4000-8000-000000038008",
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: "toolu_parent_agent",
            message: {
              id: "msg_inner_ps",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [
                {
                  type: "tool_use",
                  id: "toolu_inner_ps_1",
                  name: "PowerShell",
                  input: { command: "ping -n 601 127.0.0.1 > $null" },
                },
              ],
            },
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-inner-ps-1",
            tool_use_id: "toolu_inner_ps_1",
            description: "Wait about 600 seconds",
            is_backgrounded: false,
            parent_task_id: "task-parent-subagent",
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000038009",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );

        assert.isTrue(
          yield* moveToolCallToBackground({
            providerThread: harness.providerThread,
            nativeItemId: "toolu_inner_ps_1",
          }),
        );
        assert.deepStrictEqual(backgroundCalls, ["toolu_inner_ps_1"]);

        assert.isTrue(
          yield* stopToolCall({
            providerThread: harness.providerThread,
            nativeItemId: "toolu_inner_ps_1",
          }),
        );
        assert.deepStrictEqual(stopCalls, ["task-inner-ps-1"]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    it.effect("fails without a live Claude query", () =>
      Effect.gen(function* () {
        const backgroundCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          backgroundTasks: (toolUseId) =>
            Effect.sync(() => {
              backgroundCalls.push(toolUseId);
              return true;
            }),
        });
        const moveToolCallToBackground = harness.runtime.moveToolCallToBackground;
        assert.isDefined(moveToolCallToBackground);
        if (moveToolCallToBackground === undefined) return;
        const error = yield* Effect.flip(
          moveToolCallToBackground({
            providerThread: harness.providerThread,
            nativeItemId: "toolu_bash_1",
          }),
        );
        assert.equal(error._tag, "ProviderAdapterProtocolError");
        assert.deepStrictEqual(backgroundCalls, []);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );
  });

  describe("stopToolCall", () => {
    it.effect("maps a foreground PowerShell tool_use id to its task id and calls stopTask", () =>
      Effect.gen(function* () {
        const stopCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          stopTask: (taskId) =>
            Effect.sync(() => {
              stopCalls.push(taskId);
            }),
        });
        const stopToolCall = harness.runtime.stopToolCall;
        assert.isDefined(stopToolCall);
        if (stopToolCall === undefined) return;
        const input = harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-stop-tool-call"),
          text: "Run a slow PowerShell command in the foreground.",
        });
        yield* harness.runtime.startTurn(input);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "assistant",
            uuid: "00000000-0000-4000-8000-000000038021",
            session_id: WAKE_NATIVE_SESSION,
            parent_tool_use_id: null,
            message: {
              id: "msg_stop_tool_call_ps",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [
                {
                  type: "tool_use",
                  id: "toolu_stop_ps_1",
                  name: "PowerShell",
                  input: { command: "ping -n 601 127.0.0.1 > $null" },
                },
              ],
            },
          }),
        );
        // Before task_started arrives, no task id is known yet.
        assert.isFalse(
          yield* stopToolCall({
            providerThread: harness.providerThread,
            nativeItemId: "toolu_stop_ps_1",
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-stop-ps-1",
            tool_use_id: "toolu_stop_ps_1",
            description: "Slow PowerShell command",
            is_backgrounded: false,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000038022",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );

        const stopped = yield* stopToolCall({
          providerThread: harness.providerThread,
          nativeItemId: "toolu_stop_ps_1",
        });
        assert.isTrue(stopped);
        assert.deepStrictEqual(stopCalls, ["task-stop-ps-1"]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    // fork: the Background work popup stops a roster task that has no running turn item.
    it.effect("stops a background shell by its roster task id after the turn settles", () =>
      Effect.gen(function* () {
        const stopCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          stopTask: (taskId) => Effect.sync(() => void stopCalls.push(taskId)),
        });
        const stopToolCall = harness.runtime.stopToolCall;
        if (stopToolCall === undefined) return assert.fail("stopToolCall is missing");
        yield* harness.runtime.startTurn(
          harness.turnInput({
            providerThread: harness.providerThread,
            attemptId: RunAttemptId.make("attempt-claude-stop-roster-task"),
            text: "Start a dev server in the background.",
          }),
        );
        yield* harness.offerAndWait(wakeTaskStarted);
        yield* harness.offerAndWait(turnOneResult);
        yield* Queue.take(harness.terminalReceipts);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
        assert.isTrue(
          yield* stopToolCall({
            providerThread: harness.providerThread,
            nativeItemId: WAKE_TASK_ID,
          }),
        );
        assert.deepStrictEqual(stopCalls, [WAKE_TASK_ID]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );

    it.effect("stops a running subagent row by its task id", () =>
      Effect.gen(function* () {
        const stopCalls: Array<string> = [];
        const harness = yield* makeForkClaudeHarness({
          stopTask: (taskId) =>
            Effect.sync(() => {
              stopCalls.push(taskId);
            }),
        });
        const stopToolCall = harness.runtime.stopToolCall;
        assert.isDefined(stopToolCall);
        if (stopToolCall === undefined) return;
        yield* harness.runtime.startTurn(
          harness.turnInput({
            providerThread: harness.providerThread,
            attemptId: RunAttemptId.make("attempt-claude-stop-subagent"),
            text: "Run a subagent.",
          }),
        );
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "task-stop-subagent-1",
            tool_use_id: "toolu_stop_agent_1",
            description: "Audit",
            is_backgrounded: false,
            task_type: "local_agent",
            prompt: "Audit the commits.",
            uuid: "00000000-0000-4000-8000-000000038023",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );

        const stopped = yield* stopToolCall({
          providerThread: harness.providerThread,
          nativeItemId: "task-stop-subagent-1",
        });
        assert.isTrue(stopped);
        assert.deepStrictEqual(stopCalls, ["task-stop-subagent-1"]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
    );
  });

  // fork: turn-scoped Stop interrupts a Claude turn without closing the CLI process.
  describe("turn-scoped Stop", () => {
    const providerTurnIdOf = (attemptId: RunAttemptId) =>
      Effect.map(IdAllocator.IdAllocatorV2, (idAllocator) =>
        idAllocator.derive.providerTurn({
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${attemptId}`,
        }),
      );

    const provideStopTest = layerAdapterTest;

    it.effect("ends the running turn and keeps the CLI process and background roster", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const interruptSent = yield* Deferred.make<void>();
          const harness = yield* makeForkClaudeHarness({
            interrupt: Deferred.succeed(interruptSent, undefined).pipe(Effect.asVoid),
            close: Effect.void,
          });
          const attemptId = RunAttemptId.make("attempt-claude-turn-scoped-stop");
          yield* harness.runtime.startTurn(
            harness.turnInput({
              providerThread: harness.providerThread,
              attemptId,
              text: "Run the build in the background, then the tests.",
            }),
          );
          yield* harness.offerAndWait(wakeTaskStarted);
          const stop = yield* harness.runtime
            .interruptTurn({
              providerThread: harness.providerThread,
              providerTurnId: yield* providerTurnIdOf(attemptId),
              keepBackgroundWork: true,
            })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(interruptSent);
          yield* harness.offer(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000038910",
              result: "",
              subtype: "error_during_execution",
              isError: true,
              terminalReason: "aborted_tools",
            }),
          );
          yield* Fiber.join(stop);
          const terminal = yield* Queue.take(harness.terminalReceipts);
          const lastRoster = harness.events
            .filter(
              (
                event,
              ): event is Extract<
                ProviderAdapter.ProviderAdapterEvent,
                { type: "provider_thread.updated" }
              > => event.type === "provider_thread.updated",
            )
            .at(-1)?.providerThread.pendingBackgroundTasks;

          assert.equal(
            harness.claude.closeCount(),
            0,
            "the CLI process and its background task outlive the turn",
          );
          assert.isTrue(terminal.status === "interrupted" && terminal.backgroundWorkContinues);
          assert.equal(lastRoster?.[0]?.taskId, WAKE_TASK_ID);
          assert.isTrue(yield* harness.hasPendingBackgroundWork);
        }).pipe(Effect.provide(provideStopTest)),
      ),
    );

    it.effect(
      "backgrounds foreground subagents before interrupting and keeps them stoppable alone",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const callOrder: Array<string> = [];
            const stopped: Array<string> = [];
            const interruptSent = yield* Deferred.make<void>();
            const stopRequested = yield* Deferred.make<void>();
            const harness = yield* makeForkClaudeHarness({
              backgroundTasks: (toolUseId) =>
                Effect.sync(() => {
                  callOrder.push(`background:${toolUseId}`);
                  return true;
                }),
              interrupt: Effect.sync(() => {
                callOrder.push("interrupt");
              }).pipe(Effect.andThen(Deferred.succeed(interruptSent, undefined)), Effect.asVoid),
              stopTask: (taskId) =>
                Effect.sync(() => {
                  stopped.push(taskId);
                }).pipe(Effect.andThen(Deferred.succeed(stopRequested, undefined)), Effect.asVoid),
              close: Effect.void,
            });
            const attemptId = RunAttemptId.make("attempt-claude-turn-scoped-stop-subagent");
            yield* harness.runtime.startTurn(
              harness.turnInput({
                providerThread: harness.providerThread,
                attemptId,
                text: "Start a foreground subagent and wait.",
              }),
            );
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "system",
                subtype: "task_started",
                task_id: "agent-after-stop",
                tool_use_id: "toolu-after-stop",
                description: "Audit files",
                subagent_type: "general-purpose",
                is_backgrounded: false,
                task_type: "local_agent",
                uuid: "00000000-0000-4000-8000-000000038920",
                session_id: WAKE_NATIVE_SESSION,
              }),
            );
            const stop = yield* harness.runtime
              .interruptTurn({
                providerThread: harness.providerThread,
                providerTurnId: yield* providerTurnIdOf(attemptId),
                keepBackgroundWork: true,
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(interruptSent);
            yield* harness.offer(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000038921",
                result: "",
                subtype: "error_during_execution",
                isError: true,
                terminalReason: "aborted_tools",
              }),
            );
            yield* Fiber.join(stop);
            const terminal = yield* Queue.take(harness.terminalReceipts);
            assert.deepStrictEqual(callOrder, ["background:toolu-after-stop", "interrupt"]);
            assert.isTrue(terminal.status === "interrupted" && terminal.backgroundWorkContinues);
            const latestStatus = () =>
              harness.events
                .filter((event) => event.type === "subagent.updated")
                .findLast((event) => event.subagent.nativeTaskRef?.nativeId === "agent-after-stop")
                ?.subagent.status;
            assert.equal(latestStatus(), "running");

            const stopping = yield* harness.runtime.stopSubagent!({
              providerThread: harness.providerThread,
              nativeTaskId: "agent-after-stop",
            }).pipe(Effect.forkScoped);
            yield* Deferred.await(stopRequested);
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "system",
                subtype: "task_notification",
                task_id: "agent-after-stop",
                tool_use_id: "toolu-after-stop",
                status: "stopped",
                summary: "Stopped by user",
                uuid: "00000000-0000-4000-8000-000000038922",
                session_id: WAKE_NATIVE_SESSION,
              }),
            );
            const outcome = yield* Fiber.join(stopping);
            yield* Queue.take(harness.subagentReceipts).pipe(
              Effect.repeat({ until: (event) => event.subagent.status !== "running" }),
            );

            assert.deepStrictEqual(stopped, ["agent-after-stop"]);
            assert.equal(harness.claude.closeCount(), 0);
            assert.equal(outcome?.status, "cancelled");
            assert.equal(outcome?.result, "Stopped by user");
            assert.equal(latestStatus(), "cancelled");
          }).pipe(Effect.provide(provideStopTest)),
        ),
    );

    it.effect("closes the CLI process when Claude does not end the turn in time", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const interruptSent = yield* Deferred.make<void>();
          const harness = yield* makeForkClaudeHarness({
            interrupt: Deferred.succeed(interruptSent, undefined).pipe(Effect.asVoid),
            close: Effect.void,
          });
          const attemptId = RunAttemptId.make("attempt-claude-turn-scoped-stop-stuck");
          yield* harness.runtime.startTurn(
            harness.turnInput({
              providerThread: harness.providerThread,
              attemptId,
              text: "Run the build in the background, then the tests.",
            }),
          );
          yield* harness.offerAndWait(wakeTaskStarted);
          const stop = yield* harness.runtime
            .interruptTurn({
              providerThread: harness.providerThread,
              providerTurnId: yield* providerTurnIdOf(attemptId),
              keepBackgroundWork: true,
            })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(interruptSent);
          yield* TestClock.adjust("10 seconds");
          yield* Fiber.join(stop);
          const terminal = yield* Queue.take(harness.terminalReceipts);

          assert.equal(harness.claude.closeCount(), 1);
          assert.equal(terminal.status, "interrupted");
          assert.isFalse(
            terminal.status === "interrupted" && terminal.backgroundWorkContinues === true,
          );
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(Effect.provide(provideStopTest)),
      ),
    );

    it.effect("keeps no background work when the CLI process exits first", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const interruptSent = yield* Deferred.make<void>();
          const harness = yield* makeForkClaudeHarness({
            interrupt: Deferred.succeed(interruptSent, undefined).pipe(Effect.asVoid),
          });
          const attemptId = RunAttemptId.make("attempt-claude-turn-scoped-stop-exit");
          yield* harness.runtime.startTurn(
            harness.turnInput({
              providerThread: harness.providerThread,
              attemptId,
              text: "Run the build in the background, then the tests.",
            }),
          );
          yield* harness.offerAndWait(wakeTaskStarted);
          const stop = yield* harness.runtime
            .interruptTurn({
              providerThread: harness.providerThread,
              providerTurnId: yield* providerTurnIdOf(attemptId),
              keepBackgroundWork: true,
            })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(interruptSent);
          yield* harness.claude.endStream;
          yield* Fiber.join(stop);
          const terminal = yield* Queue.take(harness.terminalReceipts);

          assert.equal(terminal.status, "interrupted");
          assert.isFalse(
            terminal.status === "interrupted" && terminal.backgroundWorkContinues === true,
          );
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(Effect.provide(provideStopTest)),
      ),
    );

    it.effect("a full Stop during a turn-scoped Stop ends the background work too", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const interruptSent = yield* Deferred.make<void>();
          const harness = yield* makeForkClaudeHarness({
            interrupt: Deferred.succeed(interruptSent, undefined).pipe(Effect.asVoid),
            close: Effect.void,
          });
          const attemptId = RunAttemptId.make("attempt-claude-turn-scoped-then-full-stop");
          yield* harness.runtime.startTurn(
            harness.turnInput({
              providerThread: harness.providerThread,
              attemptId,
              text: "Run the build in the background, then the tests.",
            }),
          );
          yield* harness.offerAndWait(wakeTaskStarted);
          const providerTurnId = yield* providerTurnIdOf(attemptId);
          const turnScopedStop = yield* harness.runtime
            .interruptTurn({
              providerThread: harness.providerThread,
              providerTurnId,
              keepBackgroundWork: true,
            })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(interruptSent);
          yield* harness.runtime.interruptTurn({
            providerThread: harness.providerThread,
            providerTurnId,
            requestRuntimeRestart: true,
          });
          yield* Fiber.join(turnScopedStop);
          const terminal = yield* Queue.take(harness.terminalReceipts);

          assert.equal(harness.claude.closeCount(), 1);
          assert.isFalse(
            terminal.status === "interrupted" && terminal.backgroundWorkContinues === true,
          );
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }).pipe(Effect.provide(provideStopTest)),
      ),
    );

    it("declares perTaskStopAffordance so Claude Code spares background tasks on turn interrupt", () => {
      const options = ClaudeAdapter.makeClaudeQueryOptions({
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        nativeThreadId: "native-thread-per-task-stop",
        resume: false,
        cwd: "/workspace",
      });
      assert.equal(options.perTaskStopAffordance, true);
      assert.equal(ClaudeAdapter.loggedClaudeQueryOptions(options).perTaskStopAffordance, true);
    });

    it.effect(
      "uses the spare-background interrupt for turn-scoped Stop so a background subagent survives and wakes later",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const spareInterrupts = yield* Ref.make(0);
            const interruptSent = yield* Deferred.make<void>();
            const harness = yield* makeForkClaudeHarness({
              // Simulate Claude CLI 2.1.331: bare interrupt kills background agents, spare_background_tasks preserves them.
              interrupt: Deferred.succeed(interruptSent, undefined).pipe(Effect.asVoid),
              interruptKeepingBackgroundWork: Ref.update(
                spareInterrupts,
                (count) => count + 1,
              ).pipe(Effect.andThen(Deferred.succeed(interruptSent, undefined))),
              close: Effect.void,
            });
            const attemptId = RunAttemptId.make("attempt-claude-spare-bg-subagent");
            yield* harness.runtime.startTurn(
              harness.turnInput({
                providerThread: harness.providerThread,
                attemptId,
                text: "Run a subagent and a foreground wait.",
              }),
            );
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "system",
                subtype: "task_started",
                task_id: "agent-bg-spared",
                tool_use_id: "toolu-agent-bg-spared",
                description: "Run 600s foreground ping wait",
                subagent_type: "general-purpose",
                is_backgrounded: true,
                task_type: "local_agent",
                uuid: "00000000-0000-4000-8000-000000038930",
                session_id: WAKE_NATIVE_SESSION,
              }),
            );
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "system",
                subtype: "task_started",
                task_id: "fg-shell-stopped",
                tool_use_id: "toolu-fg-shell-stopped",
                description: "Wait about 600 seconds in the foreground with ping",
                is_backgrounded: false,
                task_type: "local_bash",
                uuid: "00000000-0000-4000-8000-000000038931",
                session_id: WAKE_NATIVE_SESSION,
              }),
            );

            const stop = yield* harness.runtime
              .interruptTurn({
                providerThread: harness.providerThread,
                providerTurnId: yield* providerTurnIdOf(attemptId),
                keepBackgroundWork: true,
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(interruptSent);
            if (harness.claude.interrupts() > 0) {
              // Bare interrupt without spare_background_tasks causes Claude CLI to kill the background subagent.
              yield* harness.offer(
                claudeSdkFrame({
                  type: "system",
                  subtype: "task_notification",
                  task_id: "agent-bg-spared",
                  tool_use_id: "toolu-agent-bg-spared",
                  status: "stopped",
                  summary: "Run 600s foreground ping wait",
                  uuid: "00000000-0000-4000-8000-000000038932",
                  session_id: WAKE_NATIVE_SESSION,
                }),
              );
            }
            yield* harness.offer(
              claudeSdkFrame({
                type: "system",
                subtype: "task_notification",
                task_id: "fg-shell-stopped",
                tool_use_id: "toolu-fg-shell-stopped",
                status: "stopped",
                summary: "Wait about 600 seconds in the foreground with ping",
                uuid: "00000000-0000-4000-8000-000000038933",
                session_id: WAKE_NATIVE_SESSION,
              }),
            );
            yield* harness.offer(
              makeResultFrame({
                uuid: "00000000-0000-4000-8000-000000038934",
                result: "",
                subtype: "error_during_execution",
                isError: true,
                terminalReason: "aborted_tools",
              }),
            );
            yield* Fiber.join(stop);
            const terminal = yield* Queue.take(harness.terminalReceipts);

            assert.equal(yield* Ref.get(spareInterrupts), 1);
            assert.equal(harness.claude.interrupts(), 0);
            assert.equal(harness.claude.closeCount(), 0);
            assert.isTrue(terminal.status === "interrupted" && terminal.backgroundWorkContinues);
            assert.isTrue(
              yield* harness.runtime.hasPendingBackgroundWorkForThread!(harness.providerThread, {
                includeSubagents: true,
              }),
            );
            const latestAgentStatus = () =>
              harness.events
                .filter((event) => event.type === "subagent.updated")
                .findLast((event) => event.subagent.nativeTaskRef?.nativeId === "agent-bg-spared")
                ?.subagent.status;
            assert.equal(latestAgentStatus(), "running");

            // Later completion of the spared background subagent settles it and requests a wake turn.
            yield* harness.offerAndWait(
              claudeSdkFrame({
                type: "system",
                subtype: "task_notification",
                task_id: "agent-bg-spared",
                tool_use_id: "toolu-agent-bg-spared",
                status: "completed",
                summary: "done",
                uuid: "00000000-0000-4000-8000-000000038935",
                session_id: WAKE_NATIVE_SESSION,
              }),
            );
            const wake = yield* Queue.take(harness.continuationReceipts);
            yield* Queue.take(harness.subagentReceipts).pipe(
              Effect.repeat({
                until: (event) =>
                  event.subagent.nativeTaskRef?.nativeId === "agent-bg-spared" &&
                  event.subagent.status !== "running",
              }),
            );
            assert.equal(wake.threadId, harness.threadId);
            assert.equal(latestAgentStatus(), "completed");
          }).pipe(Effect.provide(provideStopTest)),
        ),
    );
  });
  // fork: T3 MCP recovery after a failed connect at init.
  const runT3McpInitFailure = (input: {
    readonly reconnect: (
      calls: number,
    ) => Effect.Effect<void, ClaudeAdapter.ClaudeAgentSdkQueryRunnerError>;
    readonly t3Status: () => "connected" | "failed";
  }) =>
    Effect.gen(function* () {
      const reconnects: Array<string> = [];
      const harness = yield* makeForkClaudeHarness({
        mcp: {
          mcpServerStatus: Effect.sync(() => [
            {
              name: "t3-code",
              status: input.t3Status(),
              ...(input.t3Status() === "failed"
                ? { error: "connect ETIMEDOUT 127.0.0.1:3773" }
                : {}),
            },
          ]),
          reconnectMcpServer: (server) =>
            Effect.suspend(() => {
              reconnects.push(server);
              return input.reconnect(reconnects.length);
            }),
        },
      });
      yield* harness.runtime.startTurn(
        harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("t3-mcp-init-failure"),
          text: "Delegate the review",
        }),
      );
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "system",
          subtype: "init",
          uuid: "t3-mcp-init-failure-init",
          session_id: WAKE_NATIVE_SESSION,
          mcp_servers: [{ name: "t3-code", status: "failed" }],
        }),
      );
      yield* TestClock.adjust("60 seconds");
      return { harness, reconnects };
    });

  it.effect("reconnects the T3 MCP server when init reports that it failed", () =>
    Effect.gen(function* () {
      const connected = { value: false };
      const { harness, reconnects } = yield* runT3McpInitFailure({
        reconnect: () =>
          Effect.sync(() => {
            connected.value = true;
          }),
        t3Status: () => (connected.value ? "connected" : "failed"),
      });
      yield* harness.offer(
        makeResultFrame({ uuid: "t3-mcp-init-failure-result", result: "Delegated" }),
      );
      yield* Queue.take(harness.terminalReceipts);
      assert.deepEqual(reconnects, ["t3-code"]);
      assert.isFalse(
        harness.events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "system_notice" &&
            event.turnItem.title?.startsWith("T3 tools") === true,
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect("warns in the thread when the T3 MCP server does not reconnect", () =>
    Effect.gen(function* () {
      const { harness, reconnects } = yield* runT3McpInitFailure({
        reconnect: () =>
          Effect.fail(
            new ClaudeAdapter.ClaudeAgentSdkQueryRunnerError({
              method: "reconnectMcpServer",
              cause: new Error("Failed to reconnect"),
            }),
          ),
        t3Status: () => "failed",
      });
      const notice = (yield* Queue.take(harness.systemNoticeReceipts)).turnItem;
      assert.equal(notice.type, "system_notice");
      if (notice.type !== "system_notice") return;
      assert.equal(
        notice.message,
        "T3 tools are not available in this session: connect ETIMEDOUT 127.0.0.1:3773. Send the message again to retry.",
      );
      assert.deepEqual(reconnects, ["t3-code", "t3-code", "t3-code"]);
      yield* harness.offer(makeResultFrame({ uuid: "t3-mcp-init-failure-result", result: "Done" }));
      yield* Queue.take(harness.terminalReceipts);
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );
  // fork: a changed folder list keeps the process. A model change names the blockers.
  it.effect(
    "keeps a process with background work for a new folder inside cwd and names blockers for a restart",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeForkClaudeHarness();
        const policy = (workspace?: ProviderAdapter.ProviderAdapterRuntimeWorkspace) =>
          ProviderAdapter.ProviderAdapterRuntimePolicy.make({
            ...CLAUDE_TEST_RUNTIME_POLICY,
            ...(workspace === undefined ? {} : { workspace }),
          });
        const inner = {
          folders: [
            { name: "api", path: "/workspace/api", isGitRepository: true },
            { name: "web", path: "/workspace/web", isGitRepository: true },
          ],
          extraRoots: [],
        };
        const turn = (
          ordinal: number,
          runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy,
          modelSelection?: ModelSelection,
        ) =>
          harness.turnInput({
            providerThread: harness.providerThread,
            attemptId: RunAttemptId.make(`attempt-fork-workspace:${ordinal}`),
            text: `Request ${ordinal}`,
            providerTurnOrdinal: ordinal,
            runtimePolicy,
            ...(modelSelection === undefined ? {} : { modelSelection }),
          });
        const settle = Effect.gen(function* () {
          yield* harness.offerAndWait(turnOneResult);
          yield* Queue.take(harness.terminalReceipts);
        });
        const folderNote = (index: number) => {
          const content = harness.offeredMessages[index]?.message.content;
          return (Array.isArray(content) ? content : []).flatMap((block) =>
            block.type === "text" && block.text.startsWith("<external_workspace_folders>")
              ? [block.text]
              : [],
          );
        };

        yield* harness.runtime.startTurn(turn(1, policy()));
        const originalOptions = harness.getOpenedOptions();
        yield* harness.offerAndWait(wakeTaskStarted);
        yield* settle;
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
        assert.deepEqual(folderNote(0), []);

        yield* harness.runtime.startTurn(turn(2, policy(inner)));
        yield* settle;
        assert.strictEqual(harness.getOpenedOptions(), originalOptions);
        const [note] = folderNote(1);
        assert.include(note, "/workspace/api");
        assert.include(note, "/workspace/web");

        yield* harness.runtime.startTurn(turn(3, policy(inner)));
        yield* settle;
        assert.deepEqual(folderNote(2), []);
        assert.lengthOf(harness.offeredMessages, 3);

        yield* harness.runtime.startTurn(
          turn(4, policy({ ...inner, extraRoots: ["/repos/shared"] })),
        );
        yield* settle;
        assert.strictEqual(harness.getOpenedOptions(), originalOptions);

        const refusals = [
          [5, policy(inner), CLAUDE_TEST_RESTART_MODEL_SELECTION, "model"],
        ] as const;
        yield* Effect.forEach(refusals, ([ordinal, runtimePolicy, selection, reason]) =>
          harness.runtime.startTurn(turn(ordinal, runtimePolicy, selection)).pipe(
            Effect.flip,
            Effect.map((refused) => {
              assert.instanceOf(
                refused.cause,
                ClaudeAdapter.ClaudeBackgroundWorkBlocksQueryReplacementError,
              );
              const cause =
                refused.cause as ClaudeAdapter.ClaudeBackgroundWorkBlocksQueryReplacementError;
              assert.equal(cause.reason, reason);
              assert.deepEqual(cause.blocking, [
                { taskId: WAKE_TASK_ID, kind: "command", description: WAKE_TASK_DESCRIPTION },
              ]);
              assert.include(cause.message, `${WAKE_TASK_DESCRIPTION} (command)`);
            }),
          ),
        );
        assert.strictEqual(harness.getOpenedOptions(), originalOptions);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
      }).pipe(Effect.provide(layerAdapterTest)),
  );
  // fork: started prompt uuid clears a rolled-back head when interrupted before a reply.
  it.effect("an interrupted turn whose prompt started stops resuming at the rolled-back head", () =>
    Effect.gen(function* () {
      const harness = yield* makeForkClaudeHarness({
        close: Effect.void,
      });
      const pinnedThread = {
        ...harness.providerThread,
        nativeConversationHeadRef: {
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeId: "00000000-0000-4000-8000-000000025510",
          strength: "weak" as const,
        },
      };
      const interruptedInput = harness.turnInput({
        providerThread: pinnedThread,
        attemptId: RunAttemptId.make("attempt-claude-started-interrupt-after-rollback"),
        text: "Explain the build.",
        providerTurnOrdinal: 2,
        nativeThreadHasTurns: true,
      });
      yield* harness.runtime.startTurn(interruptedInput);
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "command_lifecycle",
          command_uuid: harness.promptUuid(0),
          state: "started",
          uuid: "00000000-0000-4000-8000-000000025521",
          session_id: WAKE_NATIVE_SESSION,
        }),
      );
      yield* harness.runtime.interruptTurn({
        providerThread: pinnedThread,
        providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
          driver: ClaudeAdapter.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${interruptedInput.attemptId}`,
        }),
      });
      assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");
      const afterInterrupt = harness.events.findLast(
        (event) => event.type === "provider_thread.updated",
      )?.providerThread;
      assert.isDefined(afterInterrupt);
      assert.isNull(afterInterrupt.nativeConversationHeadRef);
    }).pipe(Effect.provide(layerAdapterTest)),
  );
  // fork: started prompt uuid supports rolling back to a turn stopped before any reply.
  it.effect(
    "rolls back to a turn stopped after Claude started its prompt but before any reply",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeForkClaudeHarness({
          close: Effect.void,
        });
        const stoppedInput = harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-stopped-before-reply"),
          text: "Explain the build.",
        });
        yield* harness.runtime.startTurn(stoppedInput);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "command_lifecycle",
            command_uuid: harness.promptUuid(0),
            state: "started",
            uuid: "00000000-0000-4000-8000-000000025520",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: (yield* IdAllocator.IdAllocatorV2).derive.providerTurn({
            driver: ClaudeAdapter.CLAUDE_PROVIDER,
            nativeTurnId: `turn:${stoppedInput.attemptId}`,
          }),
        });
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "interrupted");

        const stoppedTurn = harness.lastProviderTurn();
        const rolledBack = yield* harness.runtime.rollbackThread({
          providerThread: harness.providerThread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint-claude-stopped-before-reply"),
            appRunOrdinal: 1,
            providerTurn: stoppedTurn,
            message: { role: "user", text: "Explain the build.", attachments: [] },
          },
          providerThreadTurns: [
            stoppedTurn,
            {
              ...stoppedTurn,
              id: ProviderTurnId.make("provider-turn-claude-after-stopped"),
              ordinal: 2,
              status: "completed",
            },
          ],
        });
        assert.equal(
          rolledBack.providerThread.nativeConversationHeadRef?.nativeId,
          harness.promptUuid(0),
        );

        yield* harness.runtime.startTurn(
          harness.turnInput({
            providerThread: rolledBack.providerThread,
            attemptId: RunAttemptId.make("attempt-claude-after-stopped-rollback"),
            text: "Try again.",
            providerTurnOrdinal: 2,
            nativeThreadHasTurns: true,
          }),
        );
        assert.equal(harness.getOpenedOptions()?.resumeSessionAt, harness.promptUuid(0));
      }).pipe(Effect.provide(layerAdapterTest)),
  );

  // fork: earlier-cursor fallback when the caller opts in.
  it.effect("fork: rolls back to the nearest earlier cursor when the caller opts in", () =>
    Effect.gen(function* () {
      const harness = yield* makeForkClaudeHarness({
        close: Effect.void,
      });
      const subagentUuid = "00000000-0000-4000-8000-000000000644";
      yield* harness.runtime.startTurn(
        harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-earlier-cursor-opt-in"),
          text: "Stopped before reply.",
          providerTurnOrdinal: 2,
        }),
      );
      yield* harness.offerAll([
        makeAssistantErrorFrame({
          uuid: subagentUuid,
          error: undefined,
          parentToolUseId: "toolu_subagent",
        }),
        makeResultFrame({ uuid: "00000000-0000-4000-8000-000000000645", result: "Done." }),
      ]);
      yield* Queue.take(harness.terminalReceipts);

      const syntheticTurn = harness.lastProviderTurn();
      const earlierCursor = "00000000-0000-4000-8000-000000000648";
      const turns = [
        {
          ...syntheticTurn,
          id: ProviderTurnId.make("provider-turn-claude-opt-in-earlier"),
          ordinal: 1,
          nativeTurnRef: {
            driver: ClaudeAdapter.CLAUDE_PROVIDER,
            nativeId: earlierCursor,
            strength: "weak" as const,
          },
        },
        syntheticTurn,
        {
          ...syntheticTurn,
          id: ProviderTurnId.make("provider-turn-claude-opt-in-next"),
          ordinal: 3,
        },
      ];

      const rolledBack = yield* harness.runtime.rollbackThread({
        providerThread: harness.providerThread,
        target: {
          type: "provider_turn",
          checkpointId: CheckpointId.make("checkpoint-claude-opt-in-fallback"),
          appRunOrdinal: 2,
          providerTurn: syntheticTurn,
          message: { role: "user", text: "Stopped before reply.", attachments: [] },
        },
        providerThreadTurns: turns,
        forkEarlierCursorFallback: true,
      });
      assert.equal(rolledBack.providerThread.nativeConversationHeadRef?.nativeId, earlierCursor);
      assert.equal(rolledBack.forkDroppedPrompts, 1);

      yield* harness.runtime.startTurn(
        harness.turnInput({
          providerThread: rolledBack.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-opt-in-after-fallback"),
          text: "Continue.",
          providerTurnOrdinal: 3,
          nativeThreadHasTurns: true,
        }),
      );
      assert.equal(harness.getOpenedOptions()?.resumeSessionAt, earlierCursor);
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  // fork: rewind across recovered Claude sessions (apps/server/src/fork/rewind/claudeSessionHistory.ts).
  describe("fork: rewind across recovered Claude sessions", () => {
    const SESSION_A = "702769fb-0000-4000-8000-00000000000a";
    const SESSION_B = "45087b23-0000-4000-8000-00000000000b";
    const SESSION_C = "92b17f06-0000-4000-8000-00000000000c";
    const CURSOR_RUN_35 = "77154793-0000-4000-8000-000000000030";
    const CURSOR_RUN_39 = "86f1bd78-0000-4000-8000-000000000032";

    // Serein: A holds runs 1-35 (turn 30 is run 35), B is empty, C holds run 39 (turn 32).
    const makeSereinHarness = Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-serein-" });
      const projectDir = path.join(configDir, "projects", "-workspace");
      yield* fileSystem.makeDirectory(projectDir, { recursive: true });
      const line = (type: string, uuid: string, sessionId: string) =>
        JSON.stringify({ type, uuid, sessionId, message: { role: type, content: "x" } });
      yield* fileSystem.writeFileString(
        path.join(projectDir, `${SESSION_A}.jsonl`),
        [
          line("user", "a-prompt-35", SESSION_A),
          line("assistant", CURSOR_RUN_35, SESSION_A),
          "",
        ].join("\n"),
      );
      yield* fileSystem.writeFileString(
        path.join(projectDir, `${SESSION_B}.jsonl`),
        `{"type":"last-prompt","lastPrompt":"summary","sessionId":"${SESSION_B}"}\n`,
      );
      yield* fileSystem.writeFileString(
        path.join(projectDir, `${SESSION_C}.jsonl`),
        [
          line("user", "c-prompt-39", SESSION_C),
          line("assistant", CURSOR_RUN_39, SESSION_C),
          "",
        ].join("\n"),
      );
      const freshCount = yield* Ref.make(0);
      const harness = yield* makeForkClaudeHarness({
        close: Effect.void,
        environment: { CLAUDE_CONFIG_DIR: configDir },
        allocateSessionId: Ref.updateAndGet(freshCount, (count) => count + 1).pipe(
          Effect.map((count) => `fresh-session-${count}`),
        ),
      });
      const now = yield* DateTime.now;
      const providerTurn = (ordinal: number, nativeId: string): OrchestrationV2ProviderTurn => ({
        id: ProviderTurnId.make(`provider-turn-serein-${ordinal}`),
        providerThreadId: harness.providerThread.id,
        nodeId: NodeId.make(`node-serein-${ordinal}`),
        runAttemptId: null,
        nativeTurnRef: { driver: ClaudeAdapter.CLAUDE_PROVIDER, nativeId, strength: "weak" },
        ordinal,
        status: "completed",
        startedAt: now,
        completedAt: now,
      });
      const turns = [
        providerTurn(29, "a-prompt-35"),
        providerTurn(30, CURSOR_RUN_35),
        providerTurn(31, "turn:run-attempt:serein:ordinal:38"),
        providerTurn(32, CURSOR_RUN_39),
      ];
      const atSession = (
        nativeId: string,
        nativeMetadata: OrchestrationV2ProviderThread["nativeMetadata"] = null,
      ): OrchestrationV2ProviderThread => ({
        ...harness.providerThread,
        nativeThreadRef: { driver: ClaudeAdapter.CLAUDE_PROVIDER, nativeId, strength: "strong" },
        nativeMetadata,
      });
      // The harness opened fresh-session-1. The two recoveries record their sessions as ProviderTurnStartService does.
      const recovered = withReplacedClaudeSession({
        previous: withReplacedClaudeSession({
          previous: atSession(SESSION_A),
          replacement: atSession(SESSION_B),
          providerTurns: turns.slice(0, 2),
        }),
        replacement: atSession(SESSION_C),
        providerTurns: turns.slice(0, 3),
      });
      const rollbackTo = (
        providerThread: OrchestrationV2ProviderThread,
        target: OrchestrationV2ProviderTurn,
        appRunOrdinal: number,
      ) =>
        harness.runtime.rollbackThread({
          providerThread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make(`checkpoint-serein-${appRunOrdinal}`),
            appRunOrdinal,
            providerTurn: target,
            message: { role: "user", text: `Run ${appRunOrdinal}`, attachments: [] },
          },
          providerThreadTurns: turns,
          forkEarlierCursorFallback: true,
        });
      const startOn = (providerThread: OrchestrationV2ProviderThread, label: string) =>
        harness.runtime.startTurn(
          harness.turnInput({
            providerThread,
            attemptId: RunAttemptId.make(`attempt-serein-${label}`),
            text: "Continue.",
            providerTurnOrdinal: 33,
            nativeThreadHasTurns: providerThread.nativeConversationHeadRef !== null,
          }),
        );
      return { harness, turns, atSession, recovered, rollbackTo, startOn };
    });

    it.effect("rolls back to the end of a recovered run in a fresh session with a handoff", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const serein = yield* makeSereinHarness;
          const rolledBack = yield* serein.rollbackTo(serein.recovered, serein.turns[2]!, 38);
          assert.equal(rolledBack.providerThread.nativeThreadRef?.nativeId, "fresh-session-2");
          assert.isNull(rolledBack.providerThread.nativeConversationHeadRef);
          assert.isTrue(needsFreshClaudeSession(rolledBack.providerThread));
          assert.isUndefined(rolledBack.forkDroppedPrompts);

          // The resume fails, so the start path recovers in a fresh session with a summary handoff.
          const resumeError = yield* Effect.flip(
            serein.harness.runtime.resumeThread({ providerThread: rolledBack.providerThread }),
          );
          assert.equal(resumeError._tag, "ProviderAdapterResumeThreadError");
          const replacement = withReplacedClaudeSession({
            previous: rolledBack.providerThread,
            replacement: yield* serein.harness.runtime.ensureThread({
              threadId: serein.harness.threadId,
              modelSelection: CLAUDE_TEST_MODEL_SELECTION,
              runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
            }),
            providerTurns: serein.turns,
          });
          assert.isFalse(needsFreshClaudeSession(replacement));
          yield* serein.startOn(replacement, "after-run-38");
          const opened = serein.harness.getOpenedOptions();
          assert.equal(opened?.sessionId, "fresh-session-3");
          assert.isUndefined(opened?.resume);
          assert.isUndefined(opened?.resumeSessionAt);
        }),
      ).pipe(Effect.provide(layerAdapterTest)),
    );

    it.effect("rolls back to run 35 in the older session that holds its message", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const serein = yield* makeSereinHarness;
          const rolledBack = yield* serein.rollbackTo(serein.recovered, serein.turns[1]!, 35);
          assert.equal(rolledBack.providerThread.nativeThreadRef?.nativeId, SESSION_A);
          assert.equal(
            rolledBack.providerThread.nativeConversationHeadRef?.nativeId,
            CURSOR_RUN_35,
          );
          assert.deepEqual(rolledBack.providerThread.nativeMetadata?.forkClaudeSessions, []);
          const resumed = yield* serein.harness.runtime.resumeThread({
            providerThread: rolledBack.providerThread,
          });
          yield* serein.startOn(resumed, "after-run-35");
          const opened = serein.harness.getOpenedOptions();
          assert.equal(opened?.resume, SESSION_A);
          assert.equal(opened?.resumeSessionAt, CURSOR_RUN_35);
        }),
      ).pipe(Effect.provide(layerAdapterTest)),
    );

    it.effect("keeps the current session for a target cursor that it holds", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const serein = yield* makeSereinHarness;
          const rolledBack = yield* serein.rollbackTo(serein.recovered, serein.turns[3]!, 39);
          assert.equal(rolledBack.providerThread.nativeThreadRef?.nativeId, SESSION_C);
          assert.equal(
            rolledBack.providerThread.nativeConversationHeadRef?.nativeId,
            CURSOR_RUN_39,
          );
        }),
      ).pipe(Effect.provide(layerAdapterTest)),
    );

    it.effect("reads the session files of a thread that recovered before the session list", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const serein = yield* makeSereinHarness;
          const legacy = serein.atSession(SESSION_C);
          const toRun35 = yield* serein.rollbackTo(legacy, serein.turns[1]!, 35);
          assert.equal(toRun35.providerThread.nativeThreadRef?.nativeId, SESSION_A);
          assert.equal(toRun35.providerThread.nativeConversationHeadRef?.nativeId, CURSOR_RUN_35);
          const toRun38 = yield* serein.rollbackTo(legacy, serein.turns[2]!, 38);
          assert.isTrue(needsFreshClaudeSession(toRun38.providerThread));
          assert.isNull(toRun38.providerThread.nativeConversationHeadRef);
        }),
      ).pipe(Effect.provide(layerAdapterTest)),
    );

    it.effect("fails the resume when the session transcript lacks the resume point", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const serein = yield* makeSereinHarness;
          const pinned = (nativeId: string): OrchestrationV2ProviderThread => ({
            ...serein.atSession(SESSION_C),
            nativeConversationHeadRef: {
              driver: ClaudeAdapter.CLAUDE_PROVIDER,
              nativeId,
              strength: "weak",
            },
          });
          const error = yield* Effect.flip(
            serein.harness.runtime.resumeThread({ providerThread: pinned(CURSOR_RUN_35) }),
          );
          assert.equal(error._tag, "ProviderAdapterResumeThreadError");
          assert.include(JSON.stringify(error.cause), CURSOR_RUN_35);
          yield* serein.harness.runtime.resumeThread({ providerThread: pinned(CURSOR_RUN_39) });
        }),
      ).pipe(Effect.provide(layerAdapterTest)),
    );

    it.effect("clears a buffered wake when a rollback closes the session", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeForkClaudeHarness({
            close: Effect.void,
          });
          yield* harness.runtime.startTurn(
            harness.turnInput({
              providerThread: harness.providerThread,
              attemptId: RunAttemptId.make("attempt-claude-rollback-clears-wake"),
              text: "Start the build.",
            }),
          );
          yield* harness.offer(turnOneResult);
          yield* harness.awaitTerminal(1);
          yield* harness.offerAndWait(wakeTurnInit);
          yield* harness.offerAndWait(
            makeAssistantTextFrame({
              uuid: "00000000-0000-4000-8000-000000000911",
              text: "Still working.",
            }),
          );
          yield* harness.awaitContinuation(1);
          assert.isTrue(yield* harness.hasPendingBackgroundWork);

          yield* harness.runtime.rollbackThread({
            providerThread: harness.providerThread,
            target: {
              type: "thread_start",
              checkpointId: CheckpointId.make("checkpoint-claude-rollback-clears-wake"),
              appRunOrdinal: 0,
            },
            providerThreadTurns: [],
            forkEarlierCursorFallback: true,
          });
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }),
      ).pipe(Effect.provide(layerAdapterTest)),
    );

    it.effect("does not take an error result without a turn as a background wake", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeForkClaudeHarness();
          yield* harness.runtime.startTurn(
            harness.turnInput({
              providerThread: harness.providerThread,
              attemptId: RunAttemptId.make("attempt-claude-orphan-error-result"),
              text: "Start the build.",
            }),
          );
          yield* harness.offer(turnOneResult);
          yield* harness.awaitTerminal(1);
          yield* harness.offerAndWait(
            makeResultFrame({
              uuid: "00000000-0000-4000-8000-000000000912",
              result: "",
              subtype: "error_during_execution",
              isError: true,
              numTurns: 0,
              errors: ["No message found with message.uuid of: missing"],
            }),
          );
          yield* yieldTicks(20);
          assert.lengthOf(harness.continuationRequests, 0);
          assert.isFalse(yield* harness.hasPendingBackgroundWork);
        }),
      ).pipe(Effect.provide(layerAdapterTest)),
    );
  });
  // Owed wake: settled background work keeps the session until its wake run or an explicit Stop.
  it.effect("keeps an owed wake pending after its task notification until an explicit Stop", () =>
    Effect.gen(function* () {
      const harness = yield* makeForkClaudeHarness({ close: Effect.void });
      yield* harness.runtime.startTurn(
        harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-settled-stop"),
          text: "Run the build in the background.",
        }),
      );
      yield* harness.offerAll([wakeTaskStarted, turnOneResult]);
      yield* harness.awaitTerminal(1);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);

      yield* harness.offerAndWait(wakeNotification);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);
      yield* harness.runtime.interruptTurn({
        providerThread: harness.providerThread,
        providerTurnId: harness.terminalEvents()[0]!.providerTurnId,
        requestRuntimeRestart: true,
      });
      assert.equal(
        harness.claude.closeCount(),
        1,
        "Stop must close the CLI process that owns the task",
      );
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("keeps an owed wake pending until its continuation run ends without starting", () =>
    Effect.gen(function* () {
      const harness = yield* makeForkClaudeHarness();
      yield* harness.runtime.startTurn(
        harness.turnInput({
          providerThread: harness.providerThread,
          attemptId: RunAttemptId.make("attempt-claude-wake-1"),
          text: "Run the build in the background.",
        }),
      );
      yield* harness.offerAll([wakeTaskStarted, turnOneResult]);
      yield* harness.awaitTerminal(1);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);

      yield* harness.offerAndWait(wakeNotification);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);
      yield* harness.offerAndWait(wakeTurnInit);
      yield* harness.offerAndWait(wakeAssistant);
      yield* harness.awaitContinuation(1);
      assert.equal(harness.continuationRequests[0]?.detail, WAKE_SUMMARY);
      yield* harness.offerAndWait(wakeResult);
      assert.lengthOf(harness.continuationRequests, 1);
      assert.lengthOf(harness.terminalEvents(), 1);
      assert.isTrue(yield* harness.hasPendingBackgroundWork);
      yield* harness.continuationRequests[0]!.onRunEndedWithoutStarting!();
      assert.isFalse(yield* harness.hasPendingBackgroundWork);
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});
