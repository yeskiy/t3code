# Rewind Fixes ("Edit from here" after failed and stopped runs)

Fixes for conversation rewind after failed runs, stopped turns without replies, and rollback failure reporting.

## Parts

### Part A: Prompt uuid cursor for started Claude turns without a reply

When a Claude turn ends without an assistant message cursor, the prompt uuid is its cursor if Claude started the prompt and the turn sent no steers.

- **Stopped turn:** upstream (PR #66116) records `<native turn id>:prompt:<prompt uuid>`. A rewind uses the uuid only when the transcript of the session holds it.
- **Other turns, for example a failed one:** `claudeTranscriptCursor` records the bare prompt uuid, except for a resume turn. It also clears a pinned rollback head once a started prompt wrote to the transcript.
- **Fork use of a stopped prompt:** `forkClaudeTurnCursor` reads the uuid for the Part B fallback, the Part H placement, and a thread fork from a stopped turn. With `forkEarlierCursorFallback`, `rollbackThread` also looks for the prompt in the older sessions of a recovered thread.

### Part B: Opt-in earlier-cursor fallback

When a rewind target turn has no real Claude cursor (for example, an older failed run or a turn stopped before its prompt started), `nearestEarlierClaudeCursor` finds the newest earlier turn of the same provider thread that has a real cursor.

- **Opt-in field:** `forkEarlierCursorFallback?: true` on `ProviderAdapterRollbackThreadInput`.
- `CheckpointRollbackService` sets `forkEarlierCursorFallback: true`.
- Adapter tests that call `rollbackThread` without the flag keep the upstream error behavior required by the upstream adapter test.
- **Dropped prompts:** the fallback drops the target turn and any turns without a real cursor between that earlier cursor and the target from Claude's history. T3 keeps those prompts visible in the timeline and logs `providerThreadId` and `droppedTurns`.

### Part C: Handoff boundary for a failed run's checkpoint

Upstream captures a checkpoint for every settled run, failed runs included, so the next user message keeps "Edit from here". The fork adds the handoff boundary that such a checkpoint needs.

- **Handoff boundary:** upstream lets the user edit the first prompt after a failed provider handoff through an intermediate baseline, a runless checkpoint that the next run records when the failed run has none. A failed run holds its own checkpoint, so no baseline exists. `forkIsFailedRunHandoffBoundary` (`fork/rewind/failedRunHandoffBoundary.ts`) marks that checkpoint as the boundary when the failed run is on another provider thread and the active provider thread starts with the next run.
- **Effect:** `Orchestrator`, `ProjectionStore.getCheckpointRollbackContext`, and `CheckpointRollbackService` treat the boundary like the upstream baseline: the provider conversation goes back to its start and the inline handoff is sent again. Unlike the baseline, the failed run's checkpoint has a file snapshot, so a file rewind is also allowed.
- **Shared code:** `findProviderHandoffAtRewindBoundary` in contracts does not require a predecessor without a checkpoint. `deriveAvailableRevertTurnCounts` in `ChatView.logic.ts` accepts the failed run's own checkpoint as well as a `conversationOnly` baseline.

### Part D: Real rollback failure reason

`forkRollbackFailureClientMessage` maps known `CheckpointRollbackExecutionError` reasons (`rollback-target-invalid`, `active-provider-changed`, `provider-turn-unavailable`, `shared-workspace`, `ProviderAdapterRollbackThreadError`, and other unexpected failure tags) to plain messages while keeping the upstream message for a held Git index lock and raw Git output.

- Provided in production through `ForkRollbackFailureClientMessage` (`Context.Reference` defaulting to upstream `rollbackFailureClientMessage`), wired by `layerForkRollbackFailureClientMessage` in `RuntimeLayer.layerProduction`.
- Keeping the upstream default keeps `runtimeLayer.test.ts` ("projects a rollback that fails every attempt and clears it on the next one") green without editing the upstream test.

### Part E: Dropped prompts count and web toast

- `ProviderAdapterThreadSnapshot` carries an optional `forkDroppedPrompts?: number` field set by `ClaudeAdapter.rollbackThread` when the Part B fallback runs.
- `OrchestrationV2AppThread` carries an optional `forkRollbackDroppedPrompts: { requestId, count } | null` field, cleared on a new rollback in `Orchestrator` and written by `CheckpointRollbackService` on `thread.metadata-updated`.
- After `waitForRevertedMessage` finishes in `chatViewSend.ts`, `droppedPromptsNotice.ts` shows a warning toast: `"Claude no longer sees N stopped prompts before this point."` (singular for 1).

### Part F: One-time failed-run checkpoint backfill

`backfillFailedRunCheckpoints` runs once per database at server start (`server.ts`). It scans `orchestration_v2_projection_runs` for `status = 'failed'` rows with no checkpoint, writes an event-sourced conversation-only (`status: "missing"`) checkpoint and `run.updated` event for each eligible run, logs `{ filled }`, and records completion in the `fork_backfill_markers` table (`name = 'failed-run-checkpoints-v1'`).

- Uses a small fork marker table inside SQLite instead of a settings key so the marker stays strictly per database without changing upstream settings schemas or adding a numbered persistence migration.
- Idempotent even if re-run without the marker, and never touches `completed`, `interrupted`, or `cancelled` runs.

### Part G: Retry a restore while the index is locked

A rewind can recreate a removed worktree. Its background index swap holds `index.lock` for about 1 ms. `VcsProcess.run` retries a `restoreCheckpoint` Git command 2 times, 75 ms apart, only on `GIT_INDEX_LOCKED_DETAIL`.

### Part H: Rewind across recovered Claude sessions

A recovery to a fresh Claude session keeps the same provider thread row and only replaces `nativeThreadRef`. Provider turns do not record their session, so a rewind could pin a message of an older session as the resume point of the current one.

- **Session list:** `nativeMetadata.forkClaudeSessions` holds each replaced session with its first and last turn ordinal. `withReplacedClaudeSession` appends the old session when the failed-resume recovery in `ProviderTurnStartService` starts a fresh session.
- **Same-session fallback:** the Part B fallback accepts only turns of the target turn's session.
- **Placement:** `placeClaudeRollback` keeps the current session when it holds the cursor. It moves to an older session whose transcript holds the cursor. Otherwise it moves to a fresh session id and sets `nativeMetadata.forkClaudeRecoverOnResume`.
- **Threads without a session list:** the placement reads the session files beside the current transcript. An earlier cursor from another session is refused when the nearest later cursor sits in a different session. With no readable transcript, the rewind stays in the current session.
- **Fail early:** `resumeThread` fails with `ProviderAdapterProtocolError` when the flag is set or when the session transcript lacks the resume point. The start path then recovers in a fresh session with a summary handoff. A manual resume whose resume point the session lacks fails with `ClaudeConversationNotFoundError` instead of resuming from the start of the history.
- **Wake state:** `rollbackThread` clears the wake buffer and the background roster of the closed process. An error `result` that arrives while the wake buffer is empty is not buffered as a wake.
- **Contract:** two optional fields on `OrchestrationV2ProviderThreadNativeMetadata` (`forkClaudeSessions`, `forkClaudeRecoverOnResume`), because the metadata struct drops unknown keys.

## Hook points

| Upstream file                                                   | Hook                                                                                                                                                                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/provider-core/src/server/ProviderAdapter.ts`          | `forkEarlierCursorFallback` on rollback input and `forkDroppedPrompts` on thread snapshot                                                                                                             |
| `packages/contracts/src/orchestrationV2.ts`                     | `forkRollbackDroppedPrompts` on `OrchestrationV2AppThread`                                                                                                                                            |
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`    | Part A `claudeTranscriptCursor` and `forkClaudeTurnCursor`; Part B/E earlier-cursor fallback and `forkDroppedPrompts`                                                                                 |
| `apps/server/src/orchestration-v2/CheckpointRollbackService.ts` | Pass `forkEarlierCursorFallback: true` and project `forkRollbackDroppedPrompts`                                                                                                                       |
| `apps/server/src/orchestration-v2/Orchestrator.ts`              | Clear `forkRollbackDroppedPrompts` on a new rollback request                                                                                                                                          |
| `apps/server/src/orchestration-v2/EffectWorker.ts`              | Read `ForkRollbackFailureClientMessage` for rollback failure messages                                                                                                                                 |
| `apps/server/src/orchestration-v2/runtimeLayer.ts`              | Provide `layerForkRollbackFailureClientMessage` in `layerProduction`                                                                                                                                  |
| `apps/server/src/server.ts`                                     | Run `backfillFailedRunCheckpointsOnStartup` once at startup                                                                                                                                           |
| `apps/web/src/components/chat/chatViewSend.ts`                  | Show the dropped-prompts toast after rewind completes                                                                                                                                                 |
| `apps/server/src/vcs/VcsProcess.ts`                             | Part G: retry a checkpoint restore while a worktree index swap holds `index.lock`                                                                                                                     |
| `packages/contracts/src/orchestrationV2.ts`                     | Part H: `forkClaudeSessions` and `forkClaudeRecoverOnResume` on the provider thread native metadata                                                                                                   |
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`    | Part H: same-session fallback, `placeClaudeRollback`, wake clear in `rollbackThread`, resume check in `resumeThread`, orphan error result in `bufferWakeMessage`, resume boundary in the query runner |
| `apps/server/src/orchestration-v2/ProviderTurnStartService.ts`  | Part H: `withReplacedClaudeSession` on the failed-resume recovery                                                                                                                                     |
| `apps/server/src/fork/rewind/failedRunHandoffBoundary.ts`       | Part C: `forkIsFailedRunHandoffBoundary`                                                                                                                                                              |
| `apps/server/src/orchestration-v2/Orchestrator.ts`              | Part C: the boundary acts as the baseline in `dispatchCheckpointRollback`                                                                                                                             |
| `apps/server/src/orchestration-v2/ProjectionStore.ts`           | Part C: the rewind handoff lookup accepts the failed run's own checkpoint                                                                                                                             |
| `apps/server/src/orchestration-v2/CheckpointRollbackService.ts` | Part C: the boundary acts as the baseline and keeps its file restore                                                                                                                                  |
| `packages/contracts/src/orchestrationV2.ts`                     | Part C: `findProviderHandoffAtRewindBoundary` allows a predecessor checkpoint                                                                                                                         |
| `apps/web/src/components/ChatView.logic.ts`                     | Part C: `deriveAvailableRevertTurnCounts` accepts the failed run's own checkpoint                                                                                                                     |

## Tests

`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.fork.test.ts` holds the adapter tests: Part A started prompt uuids, Part B opt-in earlier-cursor fallback, and Part H rewind across recovered sessions. The fork helpers in `apps/server/src/fork/rewind/` have unit tests next to them.

## Turn off

| Part   | How to turn off                                                                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Part A | Remove `claudeTranscriptCursor` and `forkClaudeTurnCursor` in `ClaudeAdapter.ts`. Upstream then still covers a turn that was stopped before a reply |
| Part B | Remove `forkEarlierCursorFallback: true` from `CheckpointRollbackService.ts`                                                                        |
| Part C | Remove the Part C handoff boundary hooks                                                                                                            |
| Part D | Remove `Layer.provide(layerForkRollbackFailureClientMessage)` from `runtimeLayer.ts`                                                                |
| Part E | Remove `notifyForkRollbackDroppedPrompts` from `chatViewSend.ts` and `forkRollbackDroppedPrompts` from `CheckpointRollbackService.ts`               |
| Part F | Remove `backfillFailedRunCheckpointsOnStartup` from `server.ts`                                                                                     |
| Part G | Remove the `restoreCheckpoint` retry branch from `VcsProcess.run` in `VcsProcess.ts`                                                                |
| Part H | Remove the Part H `// fork:` hooks in `ClaudeAdapter.ts` and `ProviderTurnStartService.ts`, and the `sameSession` argument of the fallback          |
