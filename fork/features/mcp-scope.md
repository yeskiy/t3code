# Per-provider MCP tool scope

Control which T3 Code MCP tool groups and single tools each provider instance receives, up to turning the T3 MCP server off for a provider.

## Problem

T3 Code registers 103 MCP tools on `/mcp` and injects the `t3-code` MCP server into every agent session it starts. Users may want to reduce context size, keep an agent focused on local coding tools, or turn T3 Code's MCP integration off for a specific provider.

## How tools reach providers today

1. `ProviderSessionManager.prepareMcpSession` issues a per-thread bearer token from `McpSessionRegistry` and writes a `McpProviderSessionConfig` into `McpProviderSessions`.
2. Each provider adapter reads `McpProviderSessions.read(threadId)` and injects `t3-code` if a config is present:
   - **Claude** (`ClaudeAdapter`): adds `mcpServers["t3-code"]` (HTTP) and `allowedTools` (`mcp__t3-code__*` or read-only subset).
   - **Codex** (`CodexAdapter`): adds `mcp_servers.t3-code` and `mcp_servers.t3-code-direct` (HTTP) plus developer instructions.
   - **ACP providers** (`packages/provider-acp`, used by Antigravity, Kiro, Grok, fx, and ACP Registry): adds stdio bridge (`acp-mcp-bridge`), optional HTTP server (with `t3-tool-exposure: deferred` for Copilot), `T3_ACP_MCP_*` environment variables, and prompt instructions.
   - **GitHub Copilot** (`packages/provider-copilot`): passes `t3-code` in the SDK session options and appends system instructions.
   - **Cursor** (`packages/provider-cursor`): adds `mcpServers` and prompt instructions.
   - **OpenCode** (`packages/provider-opencode`): registers a remote MCP server via OpenCode's runtime API and appends system instructions.
   - **Muse** (`packages/provider-muse`): passes `config.mcpServers["t3-code"]` (`streamableHttp`, `mode: "optional"`).
   - **Pi** (`packages/provider-pi`): injects `T3_MCP_URL` and `T3_MCP_BEARER_TOKEN` into its T3 MCP extension.
3. All providers already omit the `t3-code` MCP server and its instructions when `McpProviderSessions.read(threadId)` returns `undefined`.

## Storage choice

Scopes are stored on `ServerSettings.forkMcpScopes` in `settings.json`, keyed by `ProviderInstanceId`.

Why this storage:

- Zero new WebSocket RPCs, zero changes to `ws.ts`, `http.ts`, `rpc.ts`, `RpcAuthorization.ts`, or `server.ts`.
- Both `McpHttpServer` and `ProviderSessionManager` already depend on `ServerSettingsService`.
- Settings sync across web, desktop, and remote clients automatically, write atomically, strip defaults (`Full` stores no entry), and enforce `AuthSettingsWriteScope`.
- Upstream builds ignore unknown keys in `settings.json`, keeping the file compatible.

## Core tools and tool groups

When a provider is not set to `Off`, four core tools stay available:

- `send_to_user`: delivers mid-turn text verbatim (required on Claude 5.1+ where pre-tool text is summarized).
- `t3_submit_output`: lets an agent submit structured output when a run declares `outputSchema`.
- `tool_search`: lets deferring harnesses (such as GitHub Copilot ACP) load enabled tools on demand. Non-deferring clients do not see it.
- `tool_call`: runs a deferred tool by name for ACP harnesses that freeze their tool list. The scope check still runs on the tool that it calls.

When a provider is set to `Off`, the T3 MCP server is not attached at all and all tools, including core tools, are hidden and rejected.

| Group ID         | Label                         | Tools                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `delegation`     | Delegation and background (7) | `orchestrator_capabilities`, `delegate_task`, `task_status`, `task_cancel`, `t3_workflow`, `t3_workflow_stop`, `t3_background_wait`                                                                                                                                                                                                                                                                                                                         |
| `threads`        | Threads and attachments (21)  | `create_threads`, `t3_thread_launch`, `t3_thread_list`, `t3_thread_read`, `t3_thread_update`, `t3_thread_send`, `t3_thread_wait`, `t3_thread_interrupt`, `t3_thread_force_stop`, `t3_thread_organize`, `t3_thread_group`, `t3_queue`, `t3_pending_request`, `t3_thread_configure`, `t3_thread_transfer`, `t3_thread_search`, `t3_attachment_prepare_upload`, `t3_attachment_discard`, `t3_thread_send_attachments`, `t3_thread_handoff`, `t3_thread_import` |
| `projects`       | Projects (6)                  | `t3_project_list`, `t3_project_read`, `t3_project_create`, `t3_project_update`, `t3_project_delete`, `t3_project_clone`                                                                                                                                                                                                                                                                                                                                     |
| `worktrees`      | Worktrees (3)                 | `t3_worktree_handoff`, `t3_worktree_status`, `t3_worktree_list`                                                                                                                                                                                                                                                                                                                                                                                             |
| `preview`        | Browser preview (14)          | `preview_status`, `preview_open`, `preview_dialog`, `preview_navigate`, `preview_resize`, `preview_set_appearance`, `preview_snapshot`, `preview_act`, `preview_evaluate`, `preview_wait_for`, `preview_recording_start`, `preview_recording_stop`, `t3_preview_list`, `t3_preview_close`                                                                                                                                                                   |
| `html`           | HTML visuals (2)              | `html_preview`, `html_render`                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `devices`        | Devices (4)                   | `device_list`, `device_open`, `device_screenshot`, `device_close`                                                                                                                                                                                                                                                                                                                                                                                           |
| `pullRequests`   | Pull requests and CI (18)     | `link_pull_request`, `link_pull_requests`, `unlink_pull_request`, `unlink_pull_requests`, `list_thread_pull_requests`, `watch_pull_request`, `unwatch_pull_request`, `write_pull_request_guides`, `read_pull_request_guide`, `pull_request_read`, `pull_request_list`, `pull_request_create`, `pull_request_update`, `pull_request_respond`, `pull_request_review`, `pull_request_merge`, `ci_logs`, `ci_rerun`                                             |
| `issues`         | Issues (8)                    | `list_issues`, `read_issue`, `create_issue`, `comment_on_issue`, `set_issue_state`, `link_issue`, `unlink_issue`, `list_thread_issues`                                                                                                                                                                                                                                                                                                                      |
| `secrets`        | Secret requests (1)           | `request_secret`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `phoneMessages`  | Phone messages (1)            | `t3_notify_phone`                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `scheduledTasks` | Scheduled tasks (4)           | `schedule_task`, `list_scheduled_tasks`, `delete_scheduled_task`, `run_scheduled_task_now`                                                                                                                                                                                                                                                                                                                                                                  |
| `environments`   | Environments (8)              | `t3_environment_read`, `t3_environment_preferences_update`, `t3_environment_links`, `t3_environment_link`, `t3_environment_unlink`, `t3_feedback`, `t3_mcp_servers_read`, `t3_mcp_server_update`                                                                                                                                                                                                                                                            |
| `themes`         | Themes (2)                    | `t3_theme_read`, `t3_theme_set`                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Presets

- **Full** (default): all 14 groups and core tools. Existing environment, project, forge, and subagent restrictions still apply.
- **Standard**: `worktrees`, `preview`, `html`, `devices`, `pullRequests`, `issues`, `secrets`, `phoneMessages`, and core tools. Disables cross-thread orchestration (`delegation`, `threads`), project management (`projects`), `scheduledTasks`, `environments`, and `themes`.
- **Minimal**: core tools only (`send_to_user`, `t3_submit_output`, `tool_call`, `tool_search`).
- **Off**: no T3 MCP server injected into sessions; any existing session sees an empty tool list and every `tools/call` fails.

Toggling individual switches selects **Custom** whenever the enabled groups do not match a preset.

A custom scope stores each group. When a new version adds a group, an older custom scope has no value for it. Such a group is off, except `phoneMessages`, which is on (`ON_WHEN_NOT_SAVED`). Each key in `groups` must stay optional in the schema, because one missing key would make the whole `settings.json` unreadable.

## Single tools

Each provider scope can also turn off single tools in `disabledTools`. The key holds tool names from the group table above.

```json
"forkMcpScopes": {
  "claudeAgent": {
    "preset": "full",
    "disabledTools": ["pull_request_read", "pull_request_create", "ci_logs"]
  }
}
```

- **Allow rule:** a grouped tool is available only when its group is on and its name is not in `disabledTools`. Core tools stay on, and names that are not in a group have no effect.
- **Presets:** the list works with every preset, `custom` included. A preset switch keeps the list, so a tool that is off stays off when its group comes back. Under `off` the list has no effect until the provider is on again.
- **Sparse storage:** an empty list is not written, and Full with no disabled tools still stores no entry. `normalizeForkMcpProviderScope` sorts the list in catalog order and drops duplicates and names without a group.
- **Group switch:** turning a group on also removes its tools from the list. Turning a group off keeps the list.
- **Reset:** the reset button removes the whole entry, list included.
- Stored scopes without `disabledTools` decode and behave as before.

## Pull request prompt text

The `<pull_request_linking>` block has two variants. `applyForkMcpSessionCapabilities` returns `pullRequestWorkTools`, which is true when at least one of these 11 tools is available: `ci_logs`, `ci_rerun`, `pull_request_read`, `pull_request_list`, `pull_request_create`, `pull_request_update`, `pull_request_respond`, `pull_request_review`, `pull_request_merge`, `read_pull_request_guide`, `write_pull_request_guides`.

`ProviderSessionManager.prepareMcpSession` writes the value to `McpProviderSessionConfig.forkPullRequestWorkTools` on every prepare. The adapters pass it to `buildRuntimeInstructions` (`pullRequestWorkTools`), Antigravity passes it to its session system prompt, and Pi gets it as `T3_MCP_PR_WORK_TOOLS`. When the value is false, `forkPullRequestLinkingInstructions` (`packages/provider-core/src/fork/pullRequestLinking.ts`) replaces two parts of the upstream block:

| Upstream text                                                                                                             | Text while the 11 tools are off                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `If linking fails, say so.`                                                                                               | `Forge MCP tools do not link for you. A shell gh pr create or glab mr create can link the PR already. Call link_pull_request anyway: a repeat is safe. If linking fails, say so.` |
| `Use listed pull_request_* tools, ci_logs and ci_rerun, not forge CLIs, unless asked. pull_request_create links for you.` | `Do PR and CI work with the forge CLI (gh, az repos pr) or the forge MCP, then link each PR with link_pull_request, and watch it with watch_pull_request when asked.`             |

`PullRequestSyncReactor.changeRequestsCreatedBy` links a PR whose URL a shell `gh pr create` or `glab mr create` prints. It does not read `az repos pr create`, so the agent must still call `link_pull_request`, which reports `alreadyLinked` for a repeat. If the replacement no longer matches the upstream text after a merge, `pullRequestLinking.test.ts` fails. The `evals/mcp-tool-use` harness has no arm for the second variant, so its cases cover only the first.

## Server enforcement

1. **HTTP MCP boundary (`McpScopeGuard.layerForkMcpScope`)**: registered globally in `McpHttpServer.layerMcpTransport` via `McpServer.visibility`. It checks every `tools/list` and `tools/call` request for thread callers against `ServerSettingsService`. Disabled tools disappear from `tools/list` and fail `tools/call` with MCP `-32602` (`InvalidParams`), including on live sessions that cached an earlier list. Unreadable settings fail closed (`Off`). Outside MCP clients (OAuth/CLI/peer links) are unaffected.
2. **Deferred tool search (`McpToolExposure.search`)**: `tool_search` filters candidates with the same provider scope so disabled tools are never discovered or loaded.
3. **Session setup (`ProviderSessionManager.prepareMcpSession`)**: when a provider is `Off`, T3 revokes any existing thread token and clears `McpProviderSessions` so the adapter launches without T3 MCP. When `preview` or `devices` is disabled, those capabilities are stripped before issuing the credential so adapters also omit browser and device prompt instructions. The same step selects the pull request prompt variant. When the settings cannot be read, T3 still issues the session without browser and device capabilities and with the forge CLI prompt variant, so the thread keeps its skill switches. The HTTP boundary rejects every T3 tool until the settings can be read.

`tools/list`, `tools/call`, and `tool_search` all read `isForkMcpToolAllowed`, so a disabled single tool is hidden, refused with `-32602`, and not found, the same as a tool in a disabled group. `tool_call` runs its target through the same check.

The MCP gateway (`/mcp/up/<name>`) reaches only the MCP servers that the user adds in **Settings > Tools**. It never serves a T3 tool, so the scope does not apply to it. A provider that is `Off` gets no gateway route, because T3 also forgets the routes of the thread.

## Settings UI

Available as **Agent integration** on each provider page in **Settings > Providers** (`apps/web/src/fork/mcpScope/ForkMcpScopeSection.tsx`). Users open a provider, choose a preset (`Full`, `Standard`, `Minimal`, `Off`), toggle tool groups, or reset a provider back to `Full`.

Each group has a checkbox and a collapsed **Show tools** list. The list has one checkbox for each tool, with the tool name and a label made from the name. A tool checkbox writes `disabledTools`. The group checkbox shows a mixed state and an "N of M" count when some of its tools are off, and a click on it turns the whole group on. Tool checkboxes are disabled while their group is off. The preset row says how many single tools are off. Core tools are not listed as checkboxes.

## Upstream hooks (`// fork:`)

- `packages/contracts/package.json`
- `packages/contracts/src/settings.ts`
- `packages/shared/src/serverSettings.ts`
- `apps/server/src/mcp/McpHttpServer.ts`
- `apps/server/src/mcp/McpToolExposure.ts`
- `apps/server/src/mcp/toolkits/toolSearch/handlers.ts`
- `apps/server/src/orchestration-v2/ProviderSessionManager.ts`
- `apps/web/src/components/settings/ProviderSettingsPanel.tsx`
- `packages/provider-core/src/server/mcpSession.ts`
- `packages/provider-core/src/server/runtimeInstructions.ts`
- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`
- `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`
- `apps/server/src/provider/CodexDeveloperInstructions.ts`
- `apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts`
- `packages/provider-acp/src/server/adapter.ts`
- `packages/provider-copilot/src/server/adapter.ts`
- `packages/provider-cursor/src/server/adapter.ts`
- `packages/provider-muse/src/server/adapter.ts`
- `packages/provider-opencode/src/server/adapter.ts`
- `packages/provider-opencode/src/server/v2/adapter.ts`
- `packages/provider-pi/src/server/mcpExtensionSource.ts`
- `packages/provider-pi/src/server/mcpInjection.ts`
- `packages/provider-pi/src/server/mcpBridge.testkit.ts`
- `packages/provider-pi/src/server/mcpExtensionSource.test.ts`
