# Keep Background Work Alive

T3 Code keeps running in the system tray when the window closes, and Claude background commands that run for hours still wake their thread.

## Tray mode is on by default

The tray itself is upstream code (PR #65805): `apps/desktop/src/window/DesktopTray.ts`, with the switch **Settings > Labs > Keep running in tray**. Upstream has it off by default. The fork has it on, so a closed window never ends running agents.

| Client settings file             | Tray mode |
| -------------------------------- | --------- |
| No file                          | On        |
| File without `keepRunningInTray` | On        |
| File that T3 Code cannot read    | On        |
| `keepRunningInTray: true`        | On        |
| `keepRunningInTray: false`       | Off       |

macOS keeps its Dock behavior. T3 Code ignores `<userData>/fork-tray.json` and `T3_FORK_CLOSE_TO_TRAY`.

Hooks (both marked `// fork:`):

- `packages/contracts/src/settings.ts`: the decoding default of `keepRunningInTray` is `true`.
- `apps/desktop/src/window/DesktopTray.ts`: `initialize` uses `DEFAULT_CLIENT_SETTINGS` when no settings are readable.

`apps/desktop/src/window/DesktopTray.fork.test.ts` tests each row of the table.

## Hours-long Claude background commands

A Claude background command (`Bash` with `run_in_background`) that runs for more than 4 hours still finishes and wakes its thread:

1. Upstream `ProviderSessionManager.ts` keeps a session with process-bound background work pinned past `DEFAULT_MAX_IDLE_PIN_MS` (4 hours), as of upstream PR #49438. The fork adds no code for this part.
2. **Upstream PR #36029** (`fix(server): an idle Claude thread now wakes when its background command finishes`, author Alan Yang `syanga`), ported by the fork:
   - In `ClaudeAdapter.ts`, `hasPendingBackgroundWork` also checks `owedWakeTasksForNativeThread` for remembered native threads.
   - This prevents the session manager from closing the Claude CLI process in the gap between `task_notification` clearing the roster and Claude starting its wake turn.

Hook: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`.
