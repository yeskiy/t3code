import { assert, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../../testkit/story/Story.ts";

const story = Story.make({ name: "fork-turn-stop-during-start" });

const stopTurn = (threadId: ThreadId): ReturnType<typeof Thread.stop> => ({
  _tag: "CommandBuilder",
  label: "thread.stop (turn)",
  threadId,
  build: (ctx, tid) =>
    Effect.succeed({
      type: "thread.stop",
      commandId: ctx.nextCommandId("stop-turn"),
      threadId: tid,
      scope: "turn",
    }),
});

it.effect("a turn-scoped Stop during a turn start keeps earlier background work", () => {
  const thread = Thread.ref("turn-stop-during-start");
  return story(
    Story.runningTurn(thread, "start background work"),
    // A nested subagent can appear only in the provider's roster.
    Story.emit(Provider.backgroundTasks(thread, [{ taskId: "review", kind: "subagent" }])),
    Story.emit(Provider.commandItem(thread, { id: "build", command: "vp build" })),
    Story.emit(Provider.turnCompleted(thread, { childTurnsContinue: true })),
    Story.when(Thread.send(thread, "next")),
    Story.call(Provider.startTurn, { threadId: thread }),
    Story.when(stopTurn(thread)),
    // The next start would wait behind an interrupt of the earlier work.
    Story.when(Thread.send(thread, "follow-up")),
    Story.turnStarts(thread, /follow-up$/),
    Story.projection(thread, ({ runs, turnItems, providerThreads }) => {
      assert.deepEqual(
        runs.map((run) => run.status),
        ["completed", "interrupted", "running"],
      );
      assert.equal(turnItems.find((item) => item.id === "build")?.status, "running");
      assert.deepEqual(
        providerThreads.flatMap((owner) =>
          (owner.pendingBackgroundTasks ?? []).map((task) => task.taskId),
        ),
        ["review"],
      );
    }),
  );
});
