import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ForkHistoryEditLock } from "../../src/fork/historyEdit/lock/ForkHistoryEditLock.ts";
import type * as Orchestrator from "../../src/orchestration-v2/Orchestrator.ts";
import type { Step } from "./Step.ts";
import type { CommandContext } from "./ThreadCommands.ts";

type LockStep = Extract<Step, { readonly _tag: "ForkHistoryEditLock" }>;

// Dispatches the optional command, then takes or ends the history edit lease of the thread.
export const runForkHistoryEditLockStep = (
  step: LockStep,
  threadId: ThreadId,
  services: {
    readonly lock: ForkHistoryEditLock["Service"];
    readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
    readonly commandContext: CommandContext;
  },
): Effect.Effect<void, string> =>
  Effect.gen(function* () {
    const before = step.before;
    if (before !== undefined) {
      if (before.peerId !== undefined)
        return yield* Effect.fail("A peer command cannot run first.");
      const command = yield* before
        .build(services.commandContext, threadId)
        .pipe(Effect.mapError((failure) => failure.message));
      yield* services.orchestrator
        .dispatch(command)
        .pipe(Effect.mapError((error) => `the first command failed: ${error.message}`));
    }
    if (step.action === "lock") {
      yield* services.lock.acquire({ threadId, clientId: "story" });
      return;
    }
    const lease = yield* services.lock.lease(threadId);
    if (lease === null) return yield* Effect.fail(`${threadId} holds no history edit lease.`);
    yield* services.lock
      .release({ threadId, token: lease.token })
      .pipe(Effect.mapError((error) => error.detail));
  });
