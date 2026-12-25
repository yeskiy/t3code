import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ThreadId, TrimmedNonEmptyString, TurnItemId } from "./baseSchemas.ts";

export const FORK_TOOL_CALL_WS_METHODS = {
  stop: "fork.toolCall.stop",
  stopBackgroundTask: "fork.toolCall.stopBackgroundTask",
} as const;

export const ForkStopToolCallInput = Schema.Struct({
  threadId: ThreadId,
  itemId: TurnItemId,
});
export type ForkStopToolCallInput = typeof ForkStopToolCallInput.Type;

/** One background task of a thread's Claude session, by the task id the roster lists. */
export const ForkStopBackgroundTaskInput = Schema.Struct({
  threadId: ThreadId,
  taskId: TrimmedNonEmptyString,
});
export type ForkStopBackgroundTaskInput = typeof ForkStopBackgroundTaskInput.Type;

export class ForkToolCallControlError extends Schema.TaggedError<ForkToolCallControlError>()(
  "ForkToolCallControlError",
  {
    threadId: ThreadId,
    itemId: TurnItemId,
    reason: Schema.Literals(["not-running", "unsupported", "unavailable", "stop-failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not stop tool call ${this.itemId} (${this.reason}).`;
  }
}

export const WsForkStopToolCallRpc = Rpc.make(FORK_TOOL_CALL_WS_METHODS.stop, {
  payload: ForkStopToolCallInput,
  success: Schema.Void,
  error: Schema.Union([ForkToolCallControlError, EnvironmentAuthorizationError]),
});

export class ForkBackgroundTaskStopError extends Schema.TaggedError<ForkBackgroundTaskStopError>()(
  "ForkBackgroundTaskStopError",
  {
    threadId: ThreadId,
    taskId: TrimmedNonEmptyString,
    reason: Schema.Literals(["not-running", "unsupported", "unavailable", "stop-failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "not-running"
      ? "This background task is no longer running."
      : `Could not stop background task ${this.taskId} (${this.reason}).`;
  }
}

export const WsForkStopBackgroundTaskRpc = Rpc.make(FORK_TOOL_CALL_WS_METHODS.stopBackgroundTask, {
  payload: ForkStopBackgroundTaskInput,
  success: Schema.Void,
  error: Schema.Union([ForkBackgroundTaskStopError, EnvironmentAuthorizationError]),
});
