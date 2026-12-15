# Move to Background and Stop Running Tool Call

## Problem

When Claude runs a long foreground shell command (Bash or Windows PowerShell) or foreground subagent, the user had no way to detach or kill only that running call without interrupting the entire turn.

## Design

- **Contracts (`packages/contracts/src/forkToolCall.ts`, `rpc.ts`, `clientRpcPermissions.ts`, `keybindings.ts`):**
  - `fork.toolCall.moveToBackground` and `fork.toolCall.stop` RPCs accept `{ threadId, itemId }` and require `AuthOrchestrationOperateScope`.
  - `STATIC_KEYBINDING_COMMANDS` includes `toolCall.moveToBackground` and `toolCall.stop`.
- **Shared keybindings (`packages/shared/src/keybindings.ts`):**
  - `DEFAULT_KEYBINDINGS` binds `mod+b` to `toolCall.moveToBackground` with `when: "foregroundToolRunning && !terminalFocus"`, after `sidebar.toggle`.
  - `toolCall.stop` has no default binding and can be bound in Keybindings Settings.
  - `mergeWithDefaultKeybindings` keeps a conditional `toolCall.moveToBackground` rule after an unconditional `sidebar.toggle` rule on the same chord so existing `keybindings.json` files do not shadow `Ctrl+B`.
- **Server (`apps/server/src/fork/ForkToolCallControl.ts`, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`, `RpcAuthorization.ts`, `RpcInstrumentation.ts`, `ws.ts`):**
  - `ClaudeAdapter` classifies Windows `PowerShell` tool calls as `command_execution` (matching `Bash`), and propagates Claude's `is_backgrounded` state (from `task_started`, `task_updated`, and successful `backgroundTasks` moves) onto `OrchestrationV2Subagent` and `subagent` turn items as `backgrounded`.
  - `ForkToolCallControl` acquires the per-thread lock, verifies the item is a running Claude command (`command_execution`, `PowerShell`/`Bash` `dynamic_tool`) or `subagent`, resolves the root thread's Claude `providerThread` when the target item lives on a provider-native subagent child thread (`item.providerThreadId === null`), rejects `moveToBackground` early for already-backgrounded subagents, and calls the adapter with a 15 second timeout.
  - `ClaudeAdapter.moveToolCallToBackground` maps a foreground subagent task id to its `runToolUseId` (skipping already-backgrounded subagents) or uses the command's `tool_use_id`, calls `query.backgroundTasks(toolUseId)`, and marks moved subagents `backgrounded: true`.
  - `ClaudeAdapter.stopToolCall` resolves the task id from `sessionSubagentsByTaskId`, `toolUseIdsByTaskId` (including commands owned by subagents), or the thread's pending background task roster, and calls `query.stopTask(taskId)` without interrupting the turn.
- **Web (`apps/web/src/fork/toolCallBackground/*`, `ChatView.tsx`, `TimelineWorkEntryRow.tsx`, `TimelineWorkGroupRows.tsx`, `V2LifecycleRow.tsx`, `keybindings.ts`):**
  - `runningToolCall.logic.ts` separates movable foreground items (`isMovableTurnItem`) from stoppable running items (`isStoppableTurnItem`), hiding **Move to background** and skipping `Ctrl+B` for already-backgrounded subagents (`backgrounded === true` or a parent thread in `waiting` state) while the `toolCall.stop` shortcut can still stop them.
  - `ForkMoveToBackgroundButton` renders only **Move to background** (when movable, tooltip "Move to background (Ctrl+B)") on `LiveWorkEntryTimelineRow` (`work-live`), `TimelineWorkEntryRow` (expanded work rows), and `V2LifecycleRow` (`subagent` rows) without nesting buttons. The Stop for one item is in the **Background work** Details dialog (see `background-work-stop.md`). The `toolCall.stop` shortcut still stops the newest stoppable call.
  - `useForkForegroundToolTracker` publishes the focused thread's newest running movable and stoppable tool calls to `foregroundToolContext`, feeds `foregroundToolRunning` into keybinding resolution, and shows reason-specific error toasts when a move or stop is rejected.
  - `ChatView` handles `toolCall.moveToBackground` (`Ctrl+B` by default, yielding to rich-text bold when text is selected and to the terminal when focused) and `toolCall.stop` (bindable in settings).

## Tests

`apps/server/src/fork/ForkToolCallControl.test.ts` tests the server control. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.fork.test.ts` tests `moveToolCallToBackground` and `stopToolCall` in the Claude adapter.
