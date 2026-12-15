import { type OrchestrationV2ThreadShell, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import { checkStopped } from "./entryCheck.ts";

const stopped: OrchestrationV2ThreadShell = {
  ...liveThreadShell(ThreadId.make("thread:history-edit"), { activeRunId: null }),
  status: "idle",
};

const codes = (input: Partial<Parameters<typeof checkStopped>[0]>) =>
  checkStopped({ shell: stopped, runs: [], liveBackgroundWork: false, ...input }).map(
    (block) => block.code,
  );

describe("checkStopped", () => {
  it("returns no reason for a stopped thread", () => {
    expect(checkStopped({ shell: stopped, runs: [], liveBackgroundWork: false })).toEqual([]);
  });

  it("reports a running turn from the shell or from a run", () => {
    expect(codes({ shell: { ...stopped, activeRunId: RunId.make("run:1") } })).toEqual(["running"]);
    expect(codes({ runs: [{ status: "starting" }] })).toEqual(["running"]);
  });

  it("counts queued runs, held ones too", () => {
    expect(
      checkStopped({
        shell: stopped,
        runs: [{ status: "queued" }, { status: "queued" }],
        liveBackgroundWork: false,
      }),
    ).toEqual([{ code: "queued", detail: "2 messages wait in the queue." }]);
  });

  it("reports a pending runtime request", () => {
    const shell = {
      ...stopped,
      pendingRuntimeRequest: { requestId: "req:1" },
    } as unknown as OrchestrationV2ThreadShell;
    expect(codes({ shell })).toEqual(["request"]);
  });

  it("names the kinds of background work", () => {
    const shell = {
      ...stopped,
      pendingBackgroundTasks: [
        { taskId: "a", kind: "command" },
        { taskId: "b", kind: "monitor" },
      ],
    } as OrchestrationV2ThreadShell;
    expect(checkStopped({ shell, runs: [], liveBackgroundWork: false })).toEqual([
      { code: "background", detail: "Background work is running: 1 shell, 1 monitor." },
    ]);
  });

  it("reports background work that only the live adapter knows", () => {
    expect(codes({ liveBackgroundWork: true })).toEqual(["background"]);
  });

  it("reports running subagents", () => {
    expect(
      checkStopped({
        shell: { ...stopped, runningSubagentCount: 2 },
        runs: [],
        liveBackgroundWork: true,
      }),
    ).toEqual([{ code: "subagents", detail: "2 subagents are running." }]);
  });
});
