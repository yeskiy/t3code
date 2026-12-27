import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { ForkHubPush } from "../hub/ForkHubPush.ts";
import { MESSAGE_MAX_CHARACTERS, MESSAGE_TITLE_MAX_CHARACTERS } from "../hub/hubMessage.ts";

/** Counts code points, as JSON Schema does. `isMaxLength` counts most emoji twice. */
const text = (maxLength: number) =>
  Schema.String.check(
    Schema.makeFilter((value: string) => value.trim() !== "" && [...value].length <= maxLength, {
      message: `Expected 1 to ${maxLength} characters`,
      toJsonSchema: () => ({ minLength: 1, maxLength }),
    }),
  );

// It only shows a text to the user, so read-only sandboxes and plan mode may use it.
const NotifyPhoneTool = Tool.make("t3_notify_phone", {
  description:
    "Send a short text to the user's phone. A tap opens this thread. Use it for news that the user wants at once, away from the PC: an important result or change, work that is done or blocked, or a message that the user asked for. The end of a turn, a question, and an approval already alert the phone, so do not repeat those. Never include a secret.",
  parameters: Schema.Struct({
    message: text(MESSAGE_MAX_CHARACTERS).annotate({ description: "Plain text, no Markdown." }),
    title: Schema.optionalKey(
      text(MESSAGE_TITLE_MAX_CHARACTERS).annotate({ description: "Default: this thread's title." }),
    ),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ForkHubPush,
  ],
})
  .annotate(Tool.Title, "Send a message to the phone")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PhoneToolkit = Toolkit.make(NotifyPhoneTool);
