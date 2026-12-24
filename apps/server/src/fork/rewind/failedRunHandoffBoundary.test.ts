import { ProviderThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { forkIsFailedRunHandoffBoundary } from "./failedRunHandoffBoundary.ts";

describe("forkIsFailedRunHandoffBoundary", () => {
  const source = ProviderThreadId.make("source");
  const target = { id: ProviderThreadId.make("target"), firstRunOrdinal: 2 };
  const failed = {
    id: RunId.make("run-1"),
    ordinal: 1,
    status: "failed" as const,
    providerThreadId: source,
  };
  const own = { runId: failed.id, appRunOrdinal: 1 };

  it("accepts a failed run's own checkpoint before the first run of another provider thread", () => {
    expect(forkIsFailedRunHandoffBoundary(own, target, [failed])).toBe(true);
  });

  const baseline = { runId: null, appRunOrdinal: null };
  it.each([
    ["a completed run", own, [{ ...failed, status: "completed" as const }], target],
    [
      "a run on the same provider thread",
      own,
      [{ ...failed, providerThreadId: target.id }],
      target,
    ],
    ["a later first run", own, [failed], { ...target, firstRunOrdinal: 3 }],
    ["an upstream baseline", baseline, [failed], target],
  ] as const)("refuses %s", (_name, checkpoint, runs, providerThread) => {
    expect(forkIsFailedRunHandoffBoundary(checkpoint, providerThread, runs)).toBe(false);
  });
});
