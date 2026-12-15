# T3 MCP Connection Resilience

Claude sessions reach the internal T3 MCP server `t3-code` at `http://127.0.0.1:3773/mcp`. Two fork changes keep that connection usable: a longer HTTP keep-alive time, and a reconnect when Claude reports at init that `t3-code` failed.

## Cause

Claude Code is a Bun binary. Bun keeps an idle pooled socket for up to 5 minutes. The T3 server closed idle sockets after 95 s, so a tool call after a longer pause had to open a new TCP connection. On Windows, a new `connect()` to `127.0.0.1:3773` sometimes fails after about 310 ms with `ETIMEDOUT`, and the request never reaches T3.

| Measurement (provider and MCP logs since 2026-11-25) | Result                                    |
| ---------------------------------------------------- | ----------------------------------------- |
| Tool calls less than 95 s after the previous call    | 886 of 886 succeeded                      |
| Tool calls more than 95 s after the previous call    | 9 of 555 failed with `ETIMEDOUT`          |
| Sessions with `t3-code: failed` in `system/init`     | 3 (`ETIMEDOUT`), 1 more with `ECONNRESET` |

## Changes

| Change                 | Where                                                 | Behavior                                                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep-alive time        | `apps/server/src/httpResponseErrorGuard.ts`           | `HTTP_KEEP_ALIVE_TIMEOUT_MS` is `310_000`. It is longer than the Bun pool (300 s) and the cloudflared and Tailscale serve pools (90 s). Node 26 does not apply `headersTimeout` or `requestTimeout` to an idle keep-alive socket |
| Init recovery          | `apps/server/src/fork/mcpResilience/t3McpRecovery.ts` | When init reports `t3-code` as `failed` or `pending`, T3 reads the status. A `pending` server gets up to 10 checks, 500 ms apart. A `failed` server gets `reconnectMcpServer("t3-code")`, at most 3 times, 1 s apart             |
| Warning                | `forkRecoverT3Mcp` in `ClaudeAdapter.ts`              | If all reconnects fail, the turn shows the notice "T3 tools are not available in this session: <reason>. Send the message again to retry." The log gets `fork.t3-mcp-recovery`                                                   |
| One recovery at a time | `recoverT3McpAfterInit`                               | A live Claude query runs one recovery at a time. The next init starts a new one if the server is still down                                                                                                                      |

## How the tools reach the model in the same turn

T3 does not interrupt the turn and does not send the prompt again. Claude Code 2.1.332 reads its tool list again before each model request in a turn. The CLI code names this `refreshTools` and logs `tengu_mcp_tools_refreshed_mid_turn`. T3 tools are deferred behind `ToolSearch`, so the model can load them as soon as the server is connected.

A probe with the real CLI (2.1.332, Agent SDK 0.3.321) showed this. The probe started a query with an HTTP MCP server that was down at init, then started the server during the turn:

| Run                                    | Server status after the server started    | Same-turn tool call |
| -------------------------------------- | ----------------------------------------- | ------------------- |
| Server up 0 s after init, reconnect    | `connected` at 1.3 s                      | Yes (`PING_OK`)     |
| Server up 3 s after init, reconnect    | `connected` at 4.1 s                      | Yes (`PING_OK`)     |
| Server up 0 s after init, no reconnect | CLI redialed on its own at about 2 s      | Yes (`PING_OK`)     |
| Server up 3 s after init, no reconnect | CLI redialed on its own after 6 s to 11 s | Yes (`PING_OK`)     |

The CLI can also redial a failed HTTP server by itself. For this reason, T3 reads the status first and does not reset a connection that is already up. The T3 reconnect connects the server as soon as it is reachable.

A turn that ends with text and no tool call does not get a new model request, so its model does not see the tools. The next turn has them.

## Mid-session tool call failures

T3 adds no client-side retry:

- `McpHttpServerConfig` in Agent SDK 0.3.321 has `url`, `headers`, `tools`, `timeout`, and `alwaysLoad`. It has no retry option.
- Claude Code 2.1.332 sends a call again once after a closed connection when the call did not run, or when the tool has `readOnlyHint: true`. T3 sets `readOnlyHint` on its read-only tools. Claude Code does not send a call again when it cannot know whether the server got it. A second send of a T3 write tool can start work twice.
- T3 cannot retry on the server side, because the failed request never reaches it.

The longer keep-alive time removes the main cause: an idle pooled socket now outlives the Bun pool, so a call after a pause does not need a new connection.

## Tests

`apps/server/src/fork/mcpResilience/t3McpRecovery.test.ts` tests the recovery steps. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.fork.test.ts` tests the adapter: a reconnect after a failed init, and the notice when every reconnect fails.

## Turn off

1. Set `HTTP_KEEP_ALIVE_TIMEOUT_MS` back to `95_000`.
2. Remove the `forkRecoverT3Mcp` call after init in `ClaudeAdapter.ts`.
