// fork: Antigravity post-settle hold wake (fork/features/antigravity-hold-wake.md).
import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { makeAcpAdapter } from "@t3tools/provider-acp/server/adapter";
import {
  defaultAcpInitializeResult,
  makeFakeAcpRuntime,
  type FakeAcpRuntimeController,
} from "@t3tools/provider-acp/testing";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as EffectAcpErrors from "effect-acp/errors";

import { normalizeAntigravitySessionUpdate } from "../../provider/acp/AntigravityProtocol.ts";
import {
  type AntigravityAdapterOptions,
  makeAntigravityAcpAdapterFlavor,
} from "./AntigravityAdapter.ts";

const layerSession = AdapterHarness.testLayer();
const SESSION_ID = "mock-session-1";
const END_TURN = { stopReason: "end_turn" as const };
const MODELS = [{ modelId: "gemini-test-low", name: "Gemini Test Low" }] as const;
const COMMAND = {
  toolCallId: "call_fetch",
  kind: "execute",
  title: "node fetch_throughput.mjs",
  rawInput: { CommandLine: "node fetch_throughput.mjs", WaitMsBeforeAsync: 10000 },
} as const;
const msg = (text: string): EffectAcpSchema.SessionUpdate => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
});
const usage = (used: number): EffectAcpSchema.SessionUpdate => ({
  sessionUpdate: "usage_update",
  used,
  size: 1048576,
});
const commandDone: EffectAcpSchema.SessionUpdate = {
  sessionUpdate: "tool_call_update",
  ...COMMAND,
  status: "completed",
  rawOutput: { output: "done", exit_code: 0 },
};

type Send = (
  update: EffectAcpSchema.SessionUpdate,
) => Effect.Effect<void, EffectAcpErrors.AcpError>;

/** Opens Antigravity with a first prompt that leaves a command running; later prompts call onFollowUpPrompt. */
const openHoldWake = Effect.fn("openHoldWake")(function* (
  options: {
    readonly withoutWakePrompt?: boolean;
    readonly onFollowUpPrompt?: (
      promptNumber: number,
      send: Send,
    ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  } = {},
) {
  const instanceId = ProviderInstanceId.make("antigravity-test");
  const selfInvocation = yield* resolveSelfInvocation();
  const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
  const prompts: Array<ReadonlyArray<EffectAcpSchema.ContentBlock>> = [];
  const releaseSteer = yield* Deferred.make<void>();
  const controllers: Array<FakeAcpRuntimeController> = [];
  const continuationRequests: AntigravityAdapterOptions["continuationRequests"] = {
    offer: (request) => Effect.sync(() => void offers.push(request)),
  };
  const flavor = makeAntigravityAcpAdapterFlavor({
    instanceId,
    selfInvocation,
    withProcess: (_stop, task) => task,
    defaultModel: Effect.undefined,
    continuationRequests,
    random: yield* SecureRandom.SecureRandom,
    fileSystem: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
    host: yield* ProviderHost.ProviderHost,
    makeRuntime: (runtimeInput) =>
      Effect.gen(function* () {
        const fake = yield* makeFakeAcpRuntime({
          sessionId: SESSION_ID,
          initializeResult: defaultAcpInitializeResult({
            agentInfo: { name: "Antigravity ACP Server", version: "1.5.11" },
            agentCapabilities: {
              loadSession: true,
              sessionCapabilities: { resume: {} },
              promptCapabilities: { image: true, audio: false, embeddedContext: true },
            },
          }),
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: "gemini-test-low",
              options: MODELS.map((m) => ({ value: m.modelId, name: m.name })),
            },
          ],
          modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
          models: { currentModelId: "gemini-test-low", availableModels: [...MODELS] },
          onPrompt: (payload, _promptOptions, ctrl) =>
            Effect.gen(function* () {
              const send: Send = (update) =>
                ctrl.emitSessionUpdate(
                  normalizeAntigravitySessionUpdate({ sessionId: SESSION_ID, update }).update,
                );
              prompts.push(payload.prompt);
              if (prompts.length === 1) {
                yield* send({ sessionUpdate: "tool_call", ...COMMAND, status: "in_progress" });
                yield* send(msg("I'll render once the fetch finishes."));
                yield* send(usage(9000));
                return END_TURN;
              }
              if (options.onFollowUpPrompt === undefined) yield* Deferred.await(releaseSteer);
              else yield* options.onFollowUpPrompt(prompts.length, send);
              return END_TURN;
            }),
        });
        controllers.push(fake.controller);
        yield* Effect.addFinalizer(() => fake.controller.close());
        return fake.attach(runtimeInput);
      }),
  });
  const adapter = yield* makeAcpAdapter({
    instanceId,
    selfInvocation,
    flavor:
      options.withoutWakePrompt === true && flavor.postSettleCommandHold !== undefined
        ? {
            ...flavor,
            postSettleCommandHold: {
              timeout: flavor.postSettleCommandHold.timeout,
              isCommand: flavor.postSettleCommandHold.isCommand,
            },
          }
        : flavor,
    continuationRequests,
  });
  const harness = yield* AdapterHarness.open(adapter, {
    threadId: ThreadId.make("thread-antigravity-test"),
    providerSessionId: ProviderSessionId.make("provider-session-antigravity-test"),
    modelSelection: { instanceId, model: "gemini-test-low" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  const thread = yield* harness.ensureThread();
  const turn = yield* thread.startTurn("chart");
  const promptSettled = (count: number) =>
    harness.awaitMatchingEvent(
      () =>
        new Set(
          harness
            .eventsOf("turn_item.updated")
            .filter(
              (e) => e.turnItem.type === "assistant_message" && e.turnItem.status === "completed",
            )
            .map((e) => e.turnItem.id),
        ).size >= count,
      `assistant reply #${count} settled`,
    );
  yield* promptSettled(1);
  const commandStatus = () =>
    harness.turnItems(turn).find((i) => i.nativeItemRef?.nativeId === COMMAND.toolCallId)?.status;
  return {
    harness,
    turn,
    offers,
    prompts,
    promptSettled,
    commandStatus,
    cancels: () => controllers.at(-1)!.cancels(),
    releaseSteer: Deferred.succeed(releaseSteer, undefined),
  };
});

describe("AntigravityAdapter post-settle hold wake", () => {
  it.effect(
    "wakes a silent background command once on first hold expiry and finalizes on second expiry",
    () =>
      Effect.gen(function* () {
        const agy = yield* openHoldWake({
          onFollowUpPrompt: (_promptNumber, send) =>
            Effect.gen(function* () {
              yield* send(msg("Build finished; node fetch_throughput.mjs still runs."));
              yield* send(usage(9500));
            }),
        });

        yield* TestClock.adjust("20 minutes");
        assert.lengthOf(agy.prompts, 1, "must not wake before the 30-minute hold expires");

        yield* TestClock.adjust("11 minutes");
        yield* agy.promptSettled(2);
        assert.lengthOf(agy.prompts, 2, "first expiry sends one wake prompt");
        assert.deepEqual(agy.prompts[1], [
          {
            type: "text",
            text: "A background command you started (node fetch_throughput.mjs) has had no update for 30 minutes. Report now: what finished, what still runs, and how to check it later. Do not start another long command.",
          },
        ]);
        assert.include(
          agy.harness.assistantText(agy.turn),
          "Build finished; node fetch_throughput.mjs still runs.",
        );

        // The command still runs, so a second 30-minute silence finalizes without a second wake.
        yield* TestClock.adjust("20 minutes");
        assert.lengthOf(agy.prompts, 2, "must not wake a second time before the second expiry");
        yield* TestClock.adjust("11 minutes");
        const terminal = yield* agy.turn.awaitTerminal();
        assert.equal(terminal.status, "completed");
        assert.isNull(terminal.failure);
        assert.lengthOf(agy.prompts, 2, "never wakes more than once per turn");
        assert.lengthOf(agy.offers, 0);
        // The command still runs in agy, detached; its own exit settles the row.
        assert.equal(agy.commandStatus(), "running");
        assert.isFalse(yield* agy.harness.session.hasPendingBackgroundWork!);
        assert.isTrue(yield* agy.harness.session.hasRunningDetachedCommand!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect("finalizes normally when the hold-expiry wake reply finishes the command", () =>
    Effect.gen(function* () {
      const agy = yield* openHoldWake({
        onFollowUpPrompt: (_promptNumber, send) =>
          Effect.gen(function* () {
            yield* send(commandDone);
            yield* send(msg("Command finished cleanly."));
            yield* send(usage(9500));
          }),
      });

      yield* TestClock.adjust("31 minutes");
      const terminal = yield* agy.turn.awaitTerminal();
      assert.equal(terminal.status, "completed");
      assert.lengthOf(agy.prompts, 2);
      assert.include(agy.harness.assistantText(agy.turn), "Command finished cleanly.");
      assert.lengthOf(agy.offers, 0);
      assert.equal(agy.commandStatus(), "completed");
      assert.isFalse(yield* agy.harness.session.hasRunningDetachedCommand!);
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("settles a silent background command on first expiry when wakePrompt is omitted", () =>
    Effect.gen(function* () {
      const agy = yield* openHoldWake({ withoutWakePrompt: true });

      // A running tool keeps the inactivity watchdog re-armed, so 20 silent minutes do not settle the run.
      yield* TestClock.adjust("20 minutes");
      yield* TestClock.adjust("11 minutes");
      const terminal = yield* agy.turn.awaitTerminal();
      assert.equal(terminal.status, "completed");
      assert.isNull(terminal.failure);
      assert.lengthOf(agy.prompts, 1, "flavors without wakePrompt send no wake prompt");
      assert.lengthOf(agy.offers, 0, "a silent command produces no wake on its own");
      assert.equal(agy.commandStatus(), "running");
      assert.isFalse(yield* agy.harness.session.hasPendingBackgroundWork!);
      assert.isTrue(yield* agy.harness.session.hasRunningDetachedCommand!);
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("resets the command hold wait on user steer without losing the one-shot wake", () =>
    Effect.gen(function* () {
      const agy = yield* openHoldWake({
        onFollowUpPrompt: (promptNumber, send) =>
          Effect.gen(function* () {
            if (promptNumber === 3) yield* send(commandDone);
            yield* send(msg(promptNumber === 2 ? "Still running." : "Reported after wake."));
            yield* send(usage(9500));
          }),
      });

      yield* TestClock.adjust("20 minutes");
      yield* agy.turn.steer("Any status yet?");
      yield* agy.promptSettled(2);
      assert.lengthOf(agy.prompts, 2);

      // 20 minutes after the steer (40 in total): the old hold timer must not wake early.
      yield* TestClock.adjust("20 minutes");
      assert.lengthOf(agy.prompts, 2);

      // 31 minutes after the steer settled: now the one-shot wake fires.
      yield* TestClock.adjust("11 minutes");
      const terminal = yield* agy.turn.awaitTerminal();
      assert.lengthOf(agy.prompts, 3);
      assert.equal(terminal.status, "completed");
      assert.include(agy.harness.assistantText(agy.turn), "Reported after wake.");
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("interrupts a hold-expiry wake prompt cleanly on Stop", () =>
    Effect.gen(function* () {
      const agy = yield* openHoldWake();

      yield* TestClock.adjust("31 minutes");
      assert.lengthOf(agy.prompts, 2, "hold expiry wakes the agent");
      const interrupt = yield* agy.turn
        .interrupt({ requestRuntimeRestart: true })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* agy.releaseSteer;
      yield* Fiber.join(interrupt);
      assert.equal((yield* agy.turn.awaitTerminal()).status, "interrupted");
      assert.equal(agy.cancels(), 1);
      assert.lengthOf(agy.prompts, 2);
    }).pipe(Effect.provide(layerSession)),
  );
});
