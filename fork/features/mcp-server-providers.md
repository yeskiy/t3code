# Provider choice for each MCP server

Each MCP server in **Settings > Tools** says which provider instances get it: every provider, or only the selected ones.

## Setting

`ServerSettings.forkMcpServerProviders` in `settings.json` is a record from server name to a list of `ProviderInstanceId`.

```json
"forkMcpServerProviders": {
  "youtrack": ["claudeAgent", "codex"],
  "drafts": []
}
```

| Stored value             | Who gets the server     |
| ------------------------ | ----------------------- |
| No entry                 | Every provider instance |
| A list of instance ids   | Only these instances    |
| An empty list            | No provider             |
| An entry that is damaged | No provider             |

- A missing key reads as an empty record. A value that is not a record also reads as an empty record, so every provider gets the servers again.
- An id that is not valid is dropped from its list. A valid id of a deleted instance stays, and the dialog shows it as **Not found** with a remove button.
- A patch merges one entry at a time, and `null` deletes an entry.

## Who gets a server

`resolveAgentTools` is the only place that turns settings into the servers of a session. It applies the project overrides, then the switches of the thread, then the provider choice. For this reason, a thread switch cannot give a server to an instance outside the choice. The fingerprint covers the filtered list, so a session reopens only when its own servers change.

The instance is the one that the session runs on, not the instance of the thread. A delegated child, a handoff, and a provider switch each follow their own instance. When the instance is unknown, a server with an entry is refused.

| Path                                                                          | Behavior                                                                                                  |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `ProviderSessionManager` (session start, each prepare, `refreshGatewayTools`) | Resolves with the instance of the session. Every provider adapter reads its servers from this result only |
| MCP gateway, HTTP and command routes                                          | Each request checks the choice again. An open route ends when a settings change takes the server away     |
| Sign-in from a thread                                                         | Works only for a server that the instance of the provider thread gets                                     |
| Tool list of a thread (`listAgentTools`)                                      | Shows a server as off when the instance of the thread does not get it                                     |
| Startup failures                                                              | A failure of a server that the instance no longer gets is cleared                                         |
| Settings > Tools and its sign-in                                              | Lists every server, without the filter                                                                    |
| Text generation (titles, commit messages)                                     | Gets no MCP server from T3 Code                                                                           |

A command server that an agent process started itself, for example one with **Start with every session**, runs until that session reopens.

### Servers with the same name

- **Project and environment:** the entry belongs to the name. A project's own server and an environment server with the same name follow the same entry.
- **The agent's own config:** when T3 Code does not give its server to an instance, a server of the same name in the config of that agent loads as usual. This is the same behavior as for a T3 server that is off. `disabledAgentMcpServers` has no effect on a name that T3 Code defines.

## Rename and removal

`applyForkMcpServerProviders` runs with each server write in the settings service, so every client gets the same result.

- A write that removes one name and adds one name for the same owner is a rename. The entry moves to the new name, unless the write sets a choice for it or the new name already has one.
- The entry goes away with the last server of that name, in the environment and in all projects.

## Settings UI and MCP tools

- The server dialog has **Available to** with **Every provider** and **Selected providers**. The dialog writes the server and its choice in one patch. An edit that does not touch the field sends no choice.
- The row of a server names its providers when it has an entry.
- `t3_mcp_server_update` has the optional input `providers`: instance ids, or `null` for every provider. Without it, the choice stays. An unknown id fails and the error lists the valid ids. With `projectId` it needs a server of the project's own.
- `t3_mcp_servers_read` returns `providers` when at least one listed server has an entry.
- The mobile apps have no field for the choice. An edit there keeps it, and the form shows a note.

An environment that runs a build without this feature ignores the choice, and every provider there gets the server.

## Code

- `packages/contracts/src/forkMcpServerProviders.ts`
- `packages/shared/src/fork/mcpServerProviders.ts` and test
- `packages/client-runtime/src/fork/mcpServerProviders/mobileNote.ts`
- `apps/server/src/fork/mcpServerProviders/` (`mcpServerProviders.ts` and test)
- `apps/web/src/fork/mcpServerProviders/` (field, row line, hooks, logic, and browser test)

## Upstream hooks (`// fork:`)

- `packages/contracts/package.json`, `packages/shared/package.json`, `packages/client-runtime/package.json`
- `packages/contracts/src/settings.ts`
- `packages/shared/src/serverSettings.ts`
- `packages/provider-core/src/server/McpProviderSessions.ts`
- `apps/server/src/mcp/resolveAgentTools.ts`
- `apps/server/src/mcp/mcpGatewayPolicy.ts`
- `apps/server/src/mcp/McpGateway.ts`
- `apps/server/src/mcp/McpGatewayHttp.ts`
- `apps/server/src/mcp/toolkits/environment/tools.ts`
- `apps/server/src/mcp/toolkits/environment/handlers.ts`
- `apps/server/src/mcpApps/McpSignIn.ts`
- `apps/server/src/orchestration-v2/ProviderSessionManager.ts`
- `apps/server/src/provider/agentContextBudget.json` (no comment, JSON)
- `apps/server/src/server.ts`
- `apps/server/src/serverSettings.ts`
- `apps/server/src/ws.ts`
- `apps/web/src/components/settings/McpServerDialog.tsx`
- `apps/web/src/components/settings/ToolsSettingsPanel.tsx`
- `apps/mobile/src/features/settings/McpServerSheet.tsx`
- `apps/mobile-nitro/src/features/settings/McpServerScreen.tsx`
- Tests: `McpGateway.test.ts`, `ProviderSessionManager.test.ts`, `toolkits/environment/handlers.test.ts`
