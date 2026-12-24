import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

/** True when a failed run's own checkpoint sits right before the first run of another provider thread. */
export const forkIsFailedRunHandoffBoundary = (
  checkpoint: Pick<OrchestrationV2Checkpoint, "runId" | "appRunOrdinal">,
  providerThread: Pick<OrchestrationV2ProviderThread, "id" | "firstRunOrdinal">,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "providerThreadId">>,
) =>
  runs.some(
    (run) =>
      run.id === checkpoint.runId &&
      run.status === "failed" &&
      run.ordinal === checkpoint.appRunOrdinal &&
      run.providerThreadId !== null &&
      run.providerThreadId !== providerThread.id &&
      providerThread.firstRunOrdinal === run.ordinal + 1,
  );
