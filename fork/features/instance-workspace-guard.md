# Instance workspace guard

Each provider instance can have workspace roots. A deny root is a hard rule: the instance never runs in a workspace under it. Allow roots are a soft rule: outside them, the instance runs only in a thread that has an exception for that instance. Only a deliberate UI action of the owner adds an exception.

## Problem

Two Claude instances can share one sessions folder (for example `claudeAgent` and `claudeWork`, whose homes link `projects`, `sessions`, and `history.jsonl` to the same OneDrive folder). Then the history import for one instance can import the sessions of the other instance, and a personal thread can run on the work subscription.

## Settings

| Field                                         | Type                           | Meaning                                                                                                |
| --------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `providerInstances.<id>.workspaceGuard.deny`  | Array of absolute folder paths | The instance never runs in a workspace under one of these folders. No exception changes this.          |
| `providerInstances.<id>.workspaceGuard.allow` | Array of absolute folder paths | The instance runs only under these folders, unless the thread has an exception. `[]` allows no folder. |
| `forkWorkspaceGuardExceptions.<threadId>`     | Array of instance ids          | The thread may run on these instances outside their allow roots. The app writes this field.            |

The `workspaceGuard` field lives on the instance envelope, so it applies to every driver. An edit does not restart live provider instances.

The intended configuration in `settings.json`:

```json
{
  "providerInstances": {
    "claudeAgent": { "workspaceGuard": { "deny": ["E:\\Projects\\Opened\\@pag"] } },
    "antigravity": { "workspaceGuard": { "deny": ["E:\\Projects\\Opened\\@pag"] } },
    "claudeWork": { "workspaceGuard": { "allow": ["E:\\Projects\\Opened\\@pag"] } }
  }
}
```

Add the `workspaceGuard` key to the existing instance entries. Keep their other keys.

## Rules

| Rule                   | Behavior                                                                                                                                                                             | Test                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Path match             | Separators are normalized, `.` and `..` are resolved, and a trailing separator is dropped. Windows and UNC paths compare case-insensitively. A root covers itself and its subfolders | `forkWorkspaceGuard.test.ts`                           |
| Workspace              | The project root, the thread worktree, and (for imports) the session folder. A worktree under the T3 `worktrees` folder belongs to its project                                       | `forkWorkspaceGuard.test.ts`, `workspaceGuard.test.ts` |
| No project             | A thread without a project, a deleted project, and the Scratch project count as outside every allow root                                                                             | `forkWorkspaceGuard.test.ts`, `workspaceGuard.test.ts` |
| Hard rule              | A deny root refuses the run. An exception does not override it                                                                                                                       | `forkWorkspaceGuard.test.ts`                           |
| Soft rule              | Outside the allow roots, only an exception for this thread and this instance allows the run                                                                                          | `forkWorkspaceGuard.test.ts`                           |
| Bad root               | A root that is not an absolute path refuses every run of the instance until the setting is fixed                                                                                     | `forkWorkspaceGuard.test.ts`                           |
| Unreadable settings    | The server refuses the run                                                                                                                                                           | `workspaceGuard.test.ts`                               |
| No inheritance         | A child thread, a new thread from `create_threads`, and a launched thread never take the exception of their parent                                                                   | `OrchestratorMcpService.test.ts`                       |
| Only the owner adds it | No MCP tool writes `forkWorkspaceGuardExceptions`. `t3_environment_preferences_update` accepts a fixed set of keys. The web client writes it through the settings RPC                | Code review of `toolkits/environment/tools.ts`         |

## Enforcement points (server)

| Path                                                                                                              | File                                                         | Result of a refusal                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every provider turn: root, queued, steering restart, continuation, wake, delegated child, after a provider switch | `orchestration-v2/ProviderTurnStartService.ts` (`start`)     | The run fails before any provider session opens, with the error item "Workspace guard refused this run"                                                            |
| `delegate_task`                                                                                                   | `mcp/OrchestratorMcpService.ts` (`delegateTask`)             | `invalid_request` with the refusal text. No child thread                                                                                                           |
| `create_threads`                                                                                                  | `mcp/OrchestratorMcpService.ts` (`createThreads`)            | `invalid_request` with the refusal text. No thread                                                                                                                 |
| Thread launch: `t3_thread_launch`, scheduled tasks, the app launch RPC                                            | `orchestration-v2/ThreadLaunchService.ts` (`launch`)         | `ThreadLaunchError` with the refusal as cause. The MCP tool and the RPC keep its text                                                                              |
| History import (import window)                                                                                    | `project/AgentSessionImporter.ts`                            | The session is skipped and counted in `skippedCount`. No `import:` thread is created or updated                                                                    |
| Session import page (`/import-sessions`)                                                                          | `fork/sessionImport/ForkSessionImport.ts` (`resolve`, `run`) | The review dialog shows the refusal before the import, and the item stays out of the import. A run reports it as `refused`. The importer guard stays as a backstop |

A refusal names the instance, the workspace, and the rule. A soft-rule refusal also tells how to add the exception.

## Web

| Element                | File                                                      | Behavior                                                                                                                                                                                               |
| ---------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Header instance badge  | `ForkWorkspaceGuard.tsx` (`ForkWorkspaceGuardBadge`)      | Shows the instance name. "Work: exception" (warning) when an exception is in use, "Work: blocked here" or "Personal: denied here" (error) when the guard refuses. A menu adds or removes the exception |
| Exception dialog       | `ForkWorkspaceGuard.tsx` (`ForkWorkspaceGuardDialogHost`) | A send that the soft rule refuses opens "Run this thread on Work outside @pag?". Confirm adds the exception and then sends. Cancel sends nothing                                                       |
| Composer instance name | `ForkWorkspaceGuard.tsx` (`ForkComposerInstanceName`)     | Shows the instance display name beside the model picker when the model alone does not tell the instance                                                                                                |

The badge and the dialog check the instance that the model picker selects, because the next send runs on it. A thread that can switch providers through a handoff can send on another instance than its current runtime. The dialog reads the instance when the owner sends, and adds the exception for that instance.

The client check uses the same contract function as the server. The server stays the authority. For example, only the server resolves T3 worktrees to their project. The server checks the instance of the run that starts, also after a provider switch.

### Settings block

Each provider page in **Settings > Providers** has a **Workspace guard** section (`ForkWorkspaceGuardSection.tsx`, logic in `workspaceGuardSettings.logic.ts`).

| Row               | Behavior                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Deny              | The deny roots, each with a remove button. **Add folder** adds a project root, a folder from the picker, or a typed path                        |
| Allow             | The allow roots, the same controls. A removed last root drops the `allow` key, so the rule turns off. The block never writes `allow: []`        |
| Thread exceptions | The threads with an exception for this instance: title, project, and a remove button. A thread that the client did not load shows its thread id |

**Choose folder** opens the native picker on the primary environment of the desktop app. On another environment, it opens a dialog that browses the folders of that host through the filesystem browse RPC. **Enter a path** opens the same dialog. The block stores a clean absolute path: `.` and `..` resolved, no trailing separator, a capital drive letter. It refuses a relative path, a duplicate, and a root that is already in the other list.

## Upstream hooks (`// fork:`)

| File                                                           | Change                                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `packages/contracts/src/providerInstance.ts`                   | Spread `ForkWorkspaceGuardFields` into `ProviderInstanceConfig`                         |
| `packages/contracts/src/settings.ts`                           | `forkWorkspaceGuardExceptions` on `ServerSettings` and `ServerSettingsPatch`            |
| `packages/contracts/package.json`                              | `./forkWorkspaceGuard` entry in `exports`                                               |
| `packages/shared/src/serverSettings.ts`                        | Merge `forkWorkspaceGuardExceptions` per thread, `null` removes an entry                |
| `apps/server/src/orchestration-v2/ProviderTurnStartService.ts` | Check the guard after the run state loads, settle the run as failed on refusal          |
| `apps/server/src/orchestration-v2/ThreadLaunchService.ts`      | Check the guard after the instance enablement check, for a launch without a receipt     |
| `apps/server/src/mcp/OrchestratorMcpService.ts`                | Check the guard in `delegateTask` and `createThreads`                                   |
| `apps/server/src/mcp/toolkits/project/handlers.ts`             | Keep the refusal text for `t3_thread_launch`                                            |
| `apps/server/src/ws.ts`                                        | Keep the refusal text for the launch RPC                                                |
| `apps/server/src/project/AgentSessionImporter.ts`              | Skip a session that the guard refuses                                                   |
| `apps/server/src/provider/ProviderInstanceRegistry.ts`         | Exclude `workspaceGuard` from the runtime comparison                                    |
| `apps/web/src/components/ChatView.tsx`                         | Wrap the composer send, mount the dialog host, pass the composer instance to the header |
| `apps/web/src/components/chat/ChatHeader.tsx`                  | Render the instance badge                                                               |
| `apps/web/src/components/chat/ComposerControlsBar.tsx`         | Render the instance name beside the model picker                                        |
| `apps/web/src/components/settings/ProviderInstanceDetail.tsx`  | Mount `ForkWorkspaceGuardSection` after the Launch settings section                     |

## Limits

- A turn that already runs is not stopped when the settings change. The next turn is checked.
- Steering text into a running turn is not checked again, because the turn passed the check when it started.
- An exception stays in the settings after its thread is deleted. An import thread id is deterministic, so a re-import of the same session gets the old exception back.
- The guard compares paths as text. It does not resolve symbolic links or junctions.

## Turn off

Remove every Deny and Allow folder in the Workspace guard section, or remove `workspaceGuard` from the instance entries. Remove `forkWorkspaceGuardExceptions` to clear all exceptions.
