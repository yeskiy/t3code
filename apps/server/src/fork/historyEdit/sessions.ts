import type { OrchestrationV2ProviderThread } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";

// The two provider session actions that edit mode needs.
export class ForkHistorySessions extends Context.Service<
  ForkHistorySessions,
  {
    readonly liveBackgroundWork: (
      providerThread: OrchestrationV2ProviderThread,
    ) => Effect.Effect<boolean>;
    readonly release: (input: {
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly throughRunOrdinal: number;
    }) => Effect.Effect<boolean>;
  }
>()("t3/fork/historyEdit/sessions/ForkHistorySessions") {}

const make = Effect.gen(function* () {
  const sessions = yield* ProviderSessionManagerV2;
  return ForkHistorySessions.of({
    // A probe that fails counts as busy, so edit mode never opens over running work.
    liveBackgroundWork: Effect.fn("ForkHistorySessions.liveBackgroundWork")(
      function* (providerThread) {
        if (providerThread.providerSessionId === null) return false;
        const runtime = yield* sessions.get(providerThread.providerSessionId);
        if (Option.isNone(runtime)) return false;
        const probe =
          runtime.value.hasPendingBackgroundWorkForThread?.(providerThread, {
            includeSubagents: true,
          }) ?? runtime.value.hasPendingBackgroundWork;
        return probe === undefined ? false : yield* probe;
      },
      Effect.orElseSucceed(() => true),
    ),
    release: Effect.fn("ForkHistorySessions.release")(
      function* (input) {
        const providerSessionId = input.providerThread.providerSessionId;
        if (providerSessionId === null || !(yield* sessions.isLive(providerSessionId))) {
          return true;
        }
        return yield* sessions.releaseUnlessBusy({
          providerSessionId,
          ownProviderThreadIds: [],
          throughRunOrdinal: input.throughRunOrdinal,
          reason: "manual_shutdown",
          detail: "history edit",
        });
      },
      Effect.orElseSucceed(() => false),
    ),
  });
});

export const layer = Layer.effect(ForkHistorySessions, make);
