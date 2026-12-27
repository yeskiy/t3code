import { assert, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type * as Step from "../../testkit/story/Step.ts";
import { Provider, Story, Thread } from "../../testkit/story/Story.ts";

interface SentInterrupt {
  readonly keepBackgroundWork: boolean;
  readonly requestRuntimeRestart: boolean;
}

const kept: SentInterrupt = { keepBackgroundWork: true, requestRuntimeRestart: false };
const plain: SentInterrupt = { keepBackgroundWork: false, requestRuntimeRestart: false };
const full: SentInterrupt = { keepBackgroundWork: false, requestRuntimeRestart: true };

const storyFor = (interruptKeepsBackgroundWork: boolean) =>
  Story.make({
    name: "fork-turn-stop-late-start",
    providers: {
      claudeAgent: {
        driver: "claudeAgent",
        capabilities: { turns: { interruptKeepsBackgroundWork } },
      },
    },
  });

const stop = (threadId: ThreadId, scope?: "turn" | "all"): ReturnType<typeof Thread.stop> => ({
  _tag: "CommandBuilder",
  label: `thread.stop (${scope ?? "no scope"})`,
  threadId,
  build: (ctx, tid) =>
    Effect.succeed({
      type: "thread.stop",
      commandId: ctx.nextCommandId("stop"),
      threadId: tid,
      ...(scope === undefined ? {} : { scope }),
    }),
});

/** Answers the pending interrupt and records what the provider was asked to end. */
const acceptInterrupt = (sent: Array<SentInterrupt>): Step.Step => ({
  _tag: "Answer",
  op: Provider.interruptTurn,
  summary: "ok",
  answer: (calls) =>
    calls.answer(Provider.interruptTurn, ({ raw }) => {
      sent.push({
        keepBackgroundWork: raw.keepBackgroundWork === true,
        requestRuntimeRestart: raw.requestRuntimeRestart === true,
      });
      return Exit.succeed(undefined);
    }),
});

/** Turn 1 leaves a subagent and a command running. Turn 2 is sent, but the provider is silent. */
const silentSecondTurn = (thread: ThreadId) => [
  Story.runningTurn(thread, "start background work"),
  Story.emit(Provider.backgroundTasks(thread, [{ taskId: "review", kind: "subagent" }])),
  Story.emit(Provider.commandItem(thread, { id: "build", command: "vp build" })),
  Story.emit(Provider.turnCompleted(thread, { childTurnsContinue: true })),
  Story.when(Thread.send(thread, "next")),
  Story.call(Provider.startTurn, { threadId: thread }),
  Story.succeed(Provider.startTurn),
];

const lateStart = (thread: ThreadId, sent: Array<SentInterrupt>) => [
  Story.emit(Provider.noWait(Provider.turnRunning(thread))),
  Story.call(Provider.interruptTurn, { threadId: thread }),
  acceptInterrupt(sent),
];

const backgroundWorkRuns = (thread: ThreadId) =>
  Story.projection(thread, ({ turnItems, providerThreads }) => {
    assert.equal(turnItems.find((item) => item.id === "build")?.status, "running");
    assert.deepEqual(
      providerThreads.flatMap((owner) =>
        (owner.pendingBackgroundTasks ?? []).map((task) => task.taskId),
      ),
      ["review"],
    );
  });

it.effect(
  "a turn that starts after a turn-scoped Stop ends without earlier background work",
  () => {
    const thread = Thread.ref("late-start-turn-scope");
    const sent: Array<SentInterrupt> = [];
    return storyFor(true)(
      ...silentSecondTurn(thread),
      Story.when(stop(thread, "turn")),
      Story.runs(thread, ["completed", "interrupted"]),
      ...lateStart(thread, sent),
      Story.emit(Provider.turnInterrupted(thread)),
      Story.projection(thread, ({ providerTurns }) =>
        assert.deepEqual(
          providerTurns.map((turn) => turn.status),
          ["completed", "interrupted"],
        ),
      ),
      backgroundWorkRuns(thread),
    ).pipe(Effect.andThen(Effect.sync(() => assert.deepEqual(sent, [kept]))));
  },
);

it.effect("each repeat of a refused late interrupt keeps the background work", () => {
  const thread = Thread.ref("late-start-refused");
  const sent: Array<SentInterrupt> = [];
  return storyFor(true)(
    ...silentSecondTurn(thread),
    Story.when(stop(thread, "turn")),
    Story.emit(Provider.noWait(Provider.turnRunning(thread))),
    Story.call(Provider.interruptTurn, { threadId: thread }),
    Story.fail(Provider.interruptTurn, Provider.interruptError("Provider is busy.")),
    Story.advance("15 seconds"),
    Story.call(Provider.interruptTurn, { threadId: thread }),
    acceptInterrupt(sent),
    Story.emit(Provider.turnInterrupted(thread)),
  ).pipe(Effect.andThen(Effect.sync(() => assert.deepEqual(sent, [kept]))));
});

it.effect.each(["turn", "all"] as const)(
  "a message sent while the late turn stops recovers it (scope %s)",
  (scope) => {
    const thread = Thread.ref(`late-start-follow-up-${scope}`);
    const late: Array<SentInterrupt> = [];
    const recovery: Array<SentInterrupt> = [];
    return storyFor(true)(
      ...silentSecondTurn(thread),
      Story.when(stop(thread, scope)),
      // A full Stop also interrupts the turn that owns the earlier background work.
      ...(scope === "all"
        ? [Story.call(Provider.interruptTurn, { threadId: thread }), acceptInterrupt([])]
        : []),
      ...lateStart(thread, late),
      Story.when(Thread.send(thread, "follow-up")),
      Story.call(Provider.interruptTurn, { threadId: thread }),
      acceptInterrupt(recovery),
      Story.turnStarts(thread, /follow-up$/),
      ...(scope === "turn" ? [backgroundWorkRuns(thread)] : []),
    ).pipe(
      Effect.andThen(
        Effect.sync(() => {
          assert.deepEqual(late, [scope === "turn" ? kept : plain]);
          assert.deepEqual(recovery, [scope === "turn" ? kept : full]);
        }),
      ),
    );
  },
);

it.effect.each([
  { name: "without a scope", stops: [undefined] },
  { name: "for all work", stops: ["all"] },
  { name: "for all work after a turn-scoped Stop", stops: ["turn", "all"] },
] as const)("a turn that starts after a Stop $name keeps nothing", ({ stops }) => {
  const thread = Thread.ref(`late-start-${stops.map((scope) => scope ?? "none").join("-")}`);
  const sent: Array<SentInterrupt> = [];
  return storyFor(true)(
    ...silentSecondTurn(thread),
    ...stops.map((scope) => Story.when(stop(thread, scope))),
    Story.call(Provider.interruptTurn, { threadId: thread }),
    acceptInterrupt([]),
    ...lateStart(thread, sent),
    Story.emit(Provider.turnInterrupted(thread)),
  ).pipe(Effect.andThen(Effect.sync(() => assert.deepEqual(sent, [plain]))));
});

it.effect("a provider that cannot keep background work gets the same late interrupt", () => {
  const thread = Thread.ref("late-start-no-capability");
  const sent: Array<SentInterrupt> = [];
  return storyFor(false)(
    ...silentSecondTurn(thread),
    Story.when(stop(thread, "turn")),
    ...lateStart(thread, sent),
    Story.emit(Provider.turnInterrupted(thread)),
  ).pipe(Effect.andThen(Effect.sync(() => assert.deepEqual(sent, [plain]))));
});
