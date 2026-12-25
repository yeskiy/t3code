import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkTurnAgent } from "@t3tools/contracts/forkDelegationAgent";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";

import {
  COPILOT_TEST_LAYER,
  FakeCopilotRuntime,
  makeFakeCopilotAdapter,
} from "./fakeCopilotSdk.ts";

const threadId = ThreadId.make("thread:fork-copilot");
const forkAgent: ForkTurnAgent = {
  name: "worker",
  limits: [],
  instructions: "## T3 agent: worker\n\nDo the work yourself.",
};

const systemMessageOf = (input: {
  readonly forkAgent?: ForkTurnAgent;
  readonly pullRequestWorkTools?: boolean;
}) =>
  Effect.gen(function* () {
    yield* (yield* McpProviderSessions.McpProviderSessions).set({
      environmentId: EnvironmentId.make("environment-1"),
      threadId,
      providerSessionId: "session-1",
      providerInstanceId: ProviderInstanceId.make("copilot-test"),
      endpoint: "http://127.0.0.1:1/mcp",
      authorizationHeader: "Bearer test",
      browserToolsAvailable: false,
      forkPullRequestWorkTools: input.pullRequestWorkTools,
    });
    const copilot = new FakeCopilotRuntime();
    const adapter = yield* makeFakeCopilotAdapter(copilot);
    const harness = yield* AdapterHarness.open(
      {
        ...adapter,
        openSession: (session) =>
          adapter.openSession(session).pipe(
            Effect.map((runtime) => ({
              ...runtime,
              startTurn: (turn) =>
                runtime.startTurn(
                  input.forkAgent === undefined ? turn : { ...turn, forkAgent: input.forkAgent },
                ),
            })),
          ),
      },
      { cwd: "/work/project", model: "auto", threadId },
    );
    yield* (yield* harness.ensureThread()).turn("Hello");
    return copilot.session.options.systemMessage?.content ?? "";
  }).pipe(Effect.scoped);

describe("fork Copilot instructions", () => {
  it.layer(COPILOT_TEST_LAYER)((it) => {
    it.effect("sends the delegation agent text with the system message", () =>
      Effect.gen(function* () {
        assert.include(yield* systemMessageOf({ forkAgent }), forkAgent.instructions);
        assert.notInclude(yield* systemMessageOf({}), "T3 agent:");
      }),
    );

    it.effect("uses the forge CLI text when the pull request work tools are off", () =>
      Effect.gen(function* () {
        const forgeCli = "Do PR and CI work with the forge CLI";
        assert.include(yield* systemMessageOf({ pullRequestWorkTools: false }), forgeCli);
        assert.notInclude(yield* systemMessageOf({}), forgeCli);
      }),
    );
  });
});
