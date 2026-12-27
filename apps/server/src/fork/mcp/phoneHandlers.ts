import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { ForkHubPush } from "../hub/ForkHubPush.ts";
import { PhoneToolkit } from "./phoneTools.ts";

const handlers = {
  t3_notify_phone: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        yield* McpInvocationContext.McpInvocationContext,
        "t3_notify_phone",
      );
      const { sent, phones } = yield* (yield* ForkHubPush)
        .notify(thread.threadId, input)
        .pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
          ),
        );
      return {
        message: `Sent to ${sent === phones ? sent : `${sent} of ${phones}`} ${phones === 1 ? "phone" : "phones"}.`,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PhoneToolkit.tools>;

export const layer = McpToolAccess.toLayer(PhoneToolkit, handlers);
