import { describe, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../../../../testkit/story/Story.ts";

const stoppedThread = (thread: ReturnType<typeof Thread.ref>) => [
  ...Story.runningTurn(thread, "first"),
  Story.emit(Provider.turnCompleted(thread)),
  Story.runs(thread, ["completed"]),
];

describe("history edit lock gates", () => {
  it.effect("refuses a web send on a locked thread and creates no run", () => {
    const story = Story.make({ name: "history-edit-refuse-web" });
    const t1 = Thread.ref("history-edit-refuse-web");
    return story(
      stoppedThread(t1),
      Story.forkHistoryEditLock(t1, "lock"),
      Story.when(Thread.send(t1, "from the composer")),
      Story.rejected("OrchestratorDispatchError", /history edit mode/),
      Story.runs(t1, ["completed"]),
    );
  });

  it.effect("refuses queue actions on a locked thread", () => {
    const story = Story.make({ name: "history-edit-refuse-queue" });
    const t1 = Thread.ref("history-edit-refuse-queue");
    return story(
      stoppedThread(t1),
      Story.forkHistoryEditLock(t1, "lock"),
      Story.when(Thread.resumeQueue(t1)),
      Story.rejected("OrchestratorDispatchError", /history edit mode/),
    );
  });

  it.effect("queues an MCP send behind the lock and starts it after the release", () => {
    const story = Story.make({ name: "history-edit-hold-mcp" });
    const t1 = Thread.ref("history-edit-hold-mcp");
    return story(
      stoppedThread(t1),
      Story.forkHistoryEditLock(t1, "lock"),
      Story.when(
        Thread.send(t1, "from another agent", { createdBy: "agent", creationSource: "mcp" }),
      ),
      Story.runs(t1, ["completed", "queued"]),
      Story.forkHistoryEditLock(t1, "unlock"),
      Story.turnStarts(t1, /from another agent/),
      Story.runs(t1, ["completed", "running"]),
    );
  });

  it.effect("keeps a turn start committed before the lock pending until the release", () => {
    const story = Story.make({ name: "history-edit-defer-effect" });
    const t1 = Thread.ref("history-edit-defer-effect");
    return story(
      stoppedThread(t1),
      Story.forkHistoryEditLock(t1, "lock", Thread.send(t1, "sent just before the edit")),
      Story.runs(t1, ["completed", "starting"]),
      Story.forkHistoryEditLock(t1, "unlock"),
      Story.turnStarts(t1, "sent just before the edit"),
      Story.runs(t1, ["completed", "running"]),
    );
  });

  it.effect("leaves a queue that a Stop held on hold after the release", () => {
    const story = Story.make({ name: "history-edit-stop-held" });
    const t1 = Thread.ref("history-edit-stop-held");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "waiting")),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      Story.runs(t1, ["interrupted", "queued:held"]),
      Story.forkHistoryEditLock(t1, "lock"),
      Story.forkHistoryEditLock(t1, "unlock"),
      Story.runs(t1, ["interrupted", "queued:held"]),
    );
  });
});
