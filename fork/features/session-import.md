# Session-first import of agent sessions

The page `/import-sessions` lists every local Claude, Codex, and Pi session once. The user filters and selects sessions, then imports each one into a chosen project on a chosen provider instance. The import never changes, moves, or deletes an original session file.

## Entry points

| Place                | Action                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Settings > Projects  | The row "Import agent sessions" with an Open button                                                                        |
| Command palette      | The action "Import agent sessions" for a search such as "import sess" or "chat history"                                    |
| Sidebar project menu | "Import sessions into this project" opens the page with `?projectId=<id>`. New targets of the selection go to that project |

The upstream `/welcome` page keeps its project-first import.

## Page

| Area          | Content                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Header        | The scan progress ("Reading N of M files"), the session count, and Refresh                                                                                                                                               |
| Cut notice    | A warning that lists each group of files that the scan could not list, with the count and the reason                                                                                                                     |
| Filters       | Search (title, first prompt, session ID), folder (free text with suggestions), provider, instance, date range, All / New / Imported, sort                                                                                |
| List          | One row per session file: title, first prompt, provider, folder, last activity, size, message count, the "Imported into" badge, and the target project and instance of the row                                           |
| Selection bar | The count, Clear, "Select all N matching", "Set project for selection", "Set instance for selection" (only instances that every selected row can use), Review import                                                     |
| Review dialog | Each item with its target, the mode ("In place" or "Copy to project folder"), the workspace guard verdict, and the problems. The import button counts only items that the guard allows and that have no blocking problem |
| Result        | The status of each item, a link to each thread, the copy path, and the message of a refused or failed item                                                                                                               |

"New project from folder" in the project picker uses the native folder dialog. For this reason, it shows only in the desktop app.

## RPC methods

| Method                                | Scope                   | Input                                         | Output                                                                        |
| ------------------------------------- | ----------------------- | --------------------------------------------- | ----------------------------------------------------------------------------- |
| `fork.sessionImport.catalog` (stream) | `orchestration:read`    | `{ refresh? }`                                | `rows`, `progress`, and `done` events                                         |
| `fork.sessionImport.resolve`          | `orchestration:read`    | `{ items: [{ key, instanceId, projectId }] }` | One resolved item each: target root, mode, guard verdict, problems, `blocked` |
| `fork.sessionImport.run`              | `orchestration:operate` | `{ items, expectedRoots }`                    | One outcome each: `imported`, `already_imported`, `refused`, or `failed`      |

The client declares `resolve` and `run` in `CLIENT_GUARDED_RPC_SCOPES`.

## Rows and instances

| Rule                    | Behavior                                                                                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Row key                 | `<device>:<inode>` when the inode is above 0, else `path:<real path>` (lower case on Windows). Two instances whose `projects` folders link to one folder see one row                                                                                             |
| Row instances           | Only the instances whose session folder holds the file. The chosen instance can always resume the session                                                                                                                                                        |
| Suggested project       | The deepest project root that holds the session cwd, else the project of the main checkout of a linked worktree                                                                                                                                                  |
| Suggested instance      | The first instance of the row that the workspace guard allows for the suggested project. The driver default instance (`claudeAgent`, `codex`, `pi`) comes first. A Work project under the `@pag` folder gets `claudeWork`, a personal project gets `claudeAgent` |
| Guard before the import | `resolve` checks the guard of each item and the review dialog shows the refusal text. The importer guard stays as a backstop                                                                                                                                     |
| One thread per file     | The upstream importer skips a second instance that sees a physical file already imported in the same run, also on the Welcome page                                                                                                                               |

## Different target folder

A session moves when the target root differs from the session cwd and from every linked worktree of that root.

| Provider | Method                                                                                                                                                                                                                                                                                                           |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude   | Copy the file to `<instance config>/projects/<slug(target root)>/<new id>.jsonl` with the exclusive `wx` flag. Replace the old id in `sessionId` and `session_id`. Move each record `cwd` at or under the old cwd to the target root with the same tail. Copy `<old id>/subagents/` and `<old id>/tool-results/` |
| Codex    | No file change. The thread cwd is the target root. Later turns append to the original rollout                                                                                                                                                                                                                    |
| Pi       | No file change. The thread cwd is the target root. The Pi adapter forks the file into the new cwd on the first resume                                                                                                                                                                                            |

The new Claude id is a UUID made from the SHA-256 hash of the old id and the target project id. A second import of one session into the same project finds the first copy and reports "Already imported". The catalog marks the source row as imported. The copy is also a session file, so it shows as its own row.

A Codex or Pi session that is already in one project cannot go into a second project. The review shows this as a blocking problem.

The slug is `cwd.replace(/[^a-zA-Z0-9]/g, "-")`. A slug longer than 200 characters is cut to 200 characters and gets a hyphen and the base-36 Java string hash of the full path.

## Limits that stay

| Limit                                                                         | UI                                                                                 |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| A file above 256 MB gives its details from the first 1 MB                     | The row shows "Partial details" with the reason                                    |
| A file with more than 100,000 records has no message count                    | The row shows "Partial details" with the reason                                    |
| A file that cannot be read                                                    | The row shows "Unreadable". The review blocks it                                   |
| Codex subagent sessions belong to their parent                                | The cut notice counts them                                                         |
| History above 512 MB in one import call keeps the upstream 200-message window | The review shows the problem, and the result says "Imported the last 200 messages" |

OpenCode and Antigravity sessions are not listed.

## Upstream hooks

| File                                                                                                                                                                           | Hook                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/rpc.ts`, `packages/contracts/src/index.ts`                                                                                                             | The three RPCs                                                                                                          |
| `packages/contracts/src/clientRpcPermissions.ts`                                                                                                                               | Client scopes of `resolve` and `run`                                                                                    |
| `packages/client-runtime/src/rpc/client.ts`                                                                                                                                    | `catalog` is a subscription tag                                                                                         |
| `apps/server/src/ws.ts`, `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, `apps/server/src/orchestration-v2/runtimeLayer.ts` | Handlers, scopes, metrics, and the service layer                                                                        |
| `apps/server/src/project/AgentSessionScanner.ts`                                                                                                                               | Picked transcripts of all providers, no root match for picked transcripts, the message window and history limit options |
| `apps/server/src/project/AgentSessionImporter.ts`                                                                                                                              | The picked options and one thread per physical file                                                                     |
| `apps/web/src/routes/_chat.import-sessions.tsx`, `apps/web/src/routeTree.gen.ts`                                                                                               | The route                                                                                                               |
| `apps/web/src/components/settings/ProjectsSettings.tsx`, `apps/web/src/components/CommandPalette.tsx`, `apps/web/src/components/Sidebar.tsx`                                   | Entry points                                                                                                            |

## Tests

| Test                                                                                                                       | Covers                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/forkSessionImport.test.ts`                                                                         | Schema round trips                                                                                 |
| `apps/server/src/fork/sessionImport/instanceHomes.test.ts`, `discover.test.ts`, `fileKey.test.ts`                          | Session folders of each instance, discovery without an age or count cap, one key per physical file |
| `apps/server/src/fork/sessionImport/rowDetails.test.ts`, `ForkSessionImport.catalog.test.ts`                               | Row details, partial rows, the catalog stream and its cache                                        |
| `apps/server/src/fork/sessionImport/targets.test.ts`                                                                       | Project and instance suggestions, guard verdicts, problems                                         |
| `apps/server/src/fork/sessionImport/claudeSlug.test.ts`, `copySession.test.ts`                                             | The slug, the copy, the stable copy id, no overwrite                                               |
| `apps/server/src/fork/sessionImport/ForkSessionImport.run.test.ts`, `apps/server/src/project/AgentSessionImporter.test.ts` | The import run of each provider and the importer hooks                                             |
| `apps/web/src/fork/sessionImport/catalog.logic.test.ts`                                                                    | Filters, sort, selection, and targets                                                              |
| `apps/web/src/fork/sessionImport/ForkSessionImportPage.browser.test.tsx`, `entryPoints.browser.test.tsx`                   | The page and the entry points                                                                      |
| `fork/e2e/session-import/run.ts`                                                                                           | The page against an isolated app with two Claude instances that share one `projects` folder        |
