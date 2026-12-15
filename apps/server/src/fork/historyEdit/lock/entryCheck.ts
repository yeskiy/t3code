import type {
  ForkHistoryBlock,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";

const ACTIVE_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const BACKGROUND_NAMES: Readonly<Record<string, readonly [string, string]>> = {
  command: ["shell", "shells"],
  monitor: ["monitor", "monitors"],
  background_task: ["task", "tasks"],
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const backgroundDetail = (tasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"]): string => {
  const parts = Object.entries(BACKGROUND_NAMES).flatMap(([kind, [one, many]]) => {
    const n = (tasks ?? []).filter((task) => task.kind === kind).length;
    return n === 0 ? [] : [count(n, one, many)];
  });
  return parts.length === 0
    ? "Background work is running."
    : `Background work is running: ${parts.join(", ")}.`;
};

// Lists every reason that keeps the thread from the stopped state that edit mode needs.
export const checkStopped = (input: {
  readonly shell: OrchestrationV2ThreadShell;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "status">>;
  readonly liveBackgroundWork: boolean;
}): ReadonlyArray<ForkHistoryBlock> => {
  const { shell, runs } = input;
  const queued = runs.filter((run) => run.status === "queued").length;
  const tasks = shell.pendingBackgroundTasks ?? [];
  const backgroundTasks = tasks.filter((task) => task.kind !== "subagent");
  const subagents = Math.max(
    shell.runningSubagentCount ?? 0,
    tasks.filter((task) => task.kind === "subagent").length,
  );
  const running =
    shell.activeRunId !== null ||
    (shell.activityRunStatus ?? null) !== null ||
    runs.some((run) => ACTIVE_STATUSES.has(run.status));
  return [
    ...(running ? [{ code: "running" as const, detail: "A turn is running." }] : []),
    ...(queued > 0
      ? [
          {
            code: "queued" as const,
            detail: `${count(queued, "message waits", "messages wait")} in the queue.`,
          },
        ]
      : []),
    ...(shell.pendingRuntimeRequest !== null
      ? [{ code: "request" as const, detail: "The agent waits for your answer." }]
      : []),
    ...(backgroundTasks.length > 0 || (input.liveBackgroundWork && subagents === 0)
      ? [{ code: "background" as const, detail: backgroundDetail(backgroundTasks) }]
      : []),
    ...(subagents > 0
      ? [
          {
            code: "subagents" as const,
            detail: `${count(subagents, "subagent is", "subagents are")} running.`,
          },
        ]
      : []),
  ];
};
