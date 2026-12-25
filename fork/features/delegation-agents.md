# Delegation Agent Definitions

Provider-neutral agent definitions for delegated child threads across Claude, Antigravity (ACP), Codex, and GitHub Copilot.

## Problem

T3 Code delegates child threads through `delegate_task` across multiple provider drivers. Without a shared agent registry, agent instructions, skill attachments, role defaults, and safety limits would have to be duplicated in provider-specific formats that drift out of sync.

## File format

One agent per Markdown file at `<stateDir>\agents\<name>.md`. The file name without `.md` must equal `name`.

| Key           | Type                                                                              | Meaning                                                                                  |
| ------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `name`        | `^[a-z][a-z0-9-]{0,39}$`                                                          | The value of `delegate_task.agent`                                                       |
| `description` | string                                                                            | Shown in `orchestrator_capabilities`                                                     |
| `provider`    | provider instance id (optional)                                                   | Default provider instance when the caller gives no provider or driver                    |
| `roles`       | list of `delegate_task` role values                                               | A task with this role and no `agent` uses this agent. One role maps to one agent at most |
| `limits`      | list of `read-only`, `no-delegation`                                              | Neutral tool limits                                                                      |
| `skills`      | list of skill names                                                               | Inlined after the body, in this order                                                    |
| `defaults`    | map of driver kind (`claudeAgent`, `antigravity`, `codex`) to `{ model, effort }` | Used when the target has no `model`                                                      |
| body          | Markdown                                                                          | The agent instructions                                                                   |

When an agent sets `provider` and the caller gives no provider or driver, T3 uses that instance and fails if it is unavailable.

The rendered agent text delivered to a child thread:

```text
## T3 agent: <name>

<body>

Limits: <read-only: do not create, edit, or delete files.> <no-delegation: do not delegate, do the work yourself.>

### Skill: <skill name>

<SKILL.md without its frontmatter>
```

When an agent declares no `limits`, the `Limits:` paragraph is omitted.

## Where T3 reads files

- **Agent files:** `<stateDir>\agents` (only `*.md` files, sorted by name). A missing directory returns an empty list.
- **Skill roots (in search order, first match wins):**
  1. `~\.claude\skills\<name>\SKILL.md`
  2. `~\.agents\skills\<name>\SKILL.md`
  3. `~\.gemini\config\skills\<name>\SKILL.md`
- **Size cap:** the rendered agent text (header, body, limits, and inlined skills) must be `32768` bytes (32 KB) or less (`FORK_AGENT_TEXT_MAX_BYTES`). Larger agents fail `resolveForTask` and `forThread`.

## Role mapping

- An explicit `agent` name on `delegate_task` always wins over `role`.
- When `agent` is omitted and `role` is provided, T3 selects the agent whose `roles` list includes that role.
- If no agent claims the role, no agent definition is applied.
- Each role may appear in at most one agent file; duplicate claims fail `list`.

## Limits per driver

| Limit           | Claude                                                                        | Antigravity (ACP) | Codex     | MCP (`delegate_task`)                                   |
| --------------- | ----------------------------------------------------------------------------- | ----------------- | --------- | ------------------------------------------------------- |
| `read-only`     | Adds `Write`, `Edit`, `NotebookEdit` to `--disallowedTools` and includes text | Text only         | Text only | Allowed                                                 |
| `no-delegation` | Adds `Agent` to `--disallowedTools` and includes text                         | Text only         | Text only | Rejects `delegate_task` from the child for every driver |

## Side store

Child thread to agent mappings are stored in `<stateDir>\fork\delegation-agents.json` (JSON `{ version: 1, threads: { [threadId]: { agent, at } } }`).

- Loaded once when `ForkDelegationAgents` starts and kept in memory.
- Updated atomically on `record`, serialized by a single-permit semaphore.
- Retains the 5,000 newest entries sorted by `at`.

## Agent views

The owner can see which agent a delegated child runs as, and what context that agent loads.

| View                            | Where                                                                                                                                         | What it shows                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Agent badge on the subagent row | `apps/web/src/components/chat/V2LifecycleRow.tsx` (`SubagentTimelineLink`), component `apps/web/src/fork/delegationAgents/ForkAgentBadge.tsx` | The agent name beside a delegated child in the parent timeline. A click opens the details |
| Agent badge in the child thread | Lineage heading in the thread details card (`apps/web/src/components/chat/ThreadRelationshipsControl.tsx`)                                    | The same badge for the open child thread                                                  |
| Delegation agents editor        | Settings > Providers, below the provider page (`ForkDelegationAgentsSection.tsx`, `ForkAgentEditorDialog.tsx`)                                | One card per agent file, with an editor, **New agent**, and **Delete**                    |

The details show the description, the limits in plain words, the provider, the model the child runs on, the model defaults, the skills, and the size of the rendered agent text. "Show instructions" loads the full agent text on demand. A badge shows only for a thread that `record` stored. An agent that cannot render (a missing skill, a text over the cap) keeps its row and shows the problem.

## Agent editor

Each card shows the name, the description, the roles, the limits, the provider instance, the number of skills, and the size of the rendered text. A click on a card opens the editor: name, description, roles, provider instance, limits, model defaults, skills, and the instructions body. A role that another agent owns shows "(used by <agent>)" and cannot be checked. The editor checks the name, repeated drivers or skills, and a body over 32 KB before it sends. It shows the server refusal (for example a role conflict or a rendered text over the cap) in its footer.

A file that does not parse shows as a card with its problem. A click on it offers only **Delete**. Fix such a file by hand, or delete it.

The server rules for a write (`ForkDelegationAgents.save` and `remove`):

- The file name is `<name>.md`. The name pattern allows no path characters, so a name cannot leave the agents folder.
- The server builds the file text with `renderAgentFile`, then checks it with `parseAgentFile`, the one-agent-per-role rule, and the 32 KB cap of the rendered text. It writes nothing when a check fails.
- An update keeps the comments, the key order, and the unknown keys of the frontmatter. Empty optional keys are removed.
- A create or a rename fails when the target file exists. A rename writes the new file, then removes the old one. A child thread that `record` stored under the old name then shows "Agent <old> is no longer defined".
- The write is atomic (a temp file in the target folder, then a rename). The agents folder can be a link (for example to OneDrive), and the server writes through it. An agent file that is itself a link is refused for a write and a delete, so the server never follows a link out of the folder.
- One semaphore serializes the writes and the store updates.

The list RPC does not fail on a broken file. It returns that file as a `broken` detail with its problem, and it marks the agents that share a role. `list` for `delegate_task` stays strict and fails on either case.

Four RPCs serve the views and the editor. The two reads use `AuthOrchestrationReadScope`. The two writes use `AuthSettingsWriteScope`:

| RPC                               | Returns                                                                                                                                                                             |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fork.delegationAgents.list`      | `ForkAgentDetail` for every agent file. `includeInstructions: true` adds the agent text and the body                                                                                |
| `fork.delegationAgents.forThread` | `null`, or the recorded agent of the thread with the defaults of the child's driver, plus the driver and model of the child thread. `includeInstructions: true` adds the agent text |
| `fork.delegationAgents.save`      | Creates, updates, or renames one agent file (`previousName`, `agent`). Returns the saved `ForkAgentDetail`                                                                          |
| `fork.delegationAgents.remove`    | Deletes one agent file (`name`)                                                                                                                                                     |

## Hook points

| Upstream file                                                    | Hook                                                                                                                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/contracts/package.json`                                | `./forkDelegationAgent` entry in `exports`                                                                                                                   |
| `packages/contracts/src/orchestratorMcp.ts`                      | `agent` on `OrchestratorMcpDelegateTaskInput`, `agents` on `OrchestratorMcpCapabilitiesResult`                                                               |
| `packages/provider-core/src/server/ProviderAdapter.ts`           | `forkAgent` on `ProviderAdapterTurnInput`                                                                                                                    |
| `packages/provider-core/src/server/orchestrationInstructions.ts` | `forkAgentInstructions` on `T3AcpInstructionState` and `t3AcpPromptWithInstructions`                                                                         |
| `packages/provider-copilot/src/server/adapter.ts`                | Append `turnInput.forkAgent.instructions` to the session system message                                                                                      |
| `packages/provider-acp/src/server/adapter.ts`                    | Pass `turnInput.forkAgent.instructions` into `instructionState`                                                                                              |
| `apps/server/src/mcp/OrchestratorMcpService.ts`                  | List `agents` in `capabilities`, enforce `no-delegation` on local and remote `delegateTask`, resolve agent and defaults, record child thread before dispatch |
| `apps/server/src/mcp/toolkits/orchestrator/tools.ts`             | Set `anthropic/alwaysLoad` on `orchestrator_capabilities`, `delegate_task`, `task_status`, and `task_cancel` so Claude Code loads them without ToolSearch    |
| `apps/server/src/orchestration-v2/RunExecutionService.ts`        | Load `forkAgent` for the run's thread and attach to `turnInput` (log and skip on broken definition)                                                          |
| `apps/server/src/orchestration-v2/runtimeLayer.ts`               | Provide `ForkDelegationAgents.layer` to `RunExecutionService` and expose it from `layer` so `OrchestratorMcpService` shares the same memoized instance       |
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`     | Pass `forkClaudeAgentParts(turnInput.forkAgent)` into `forkClaudeLaunch.resolve`                                                                             |
| `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`      | Spread `forkCodexAgentContext(input.forkAgent)` into `additionalContext` and pass `turnInput.forkAgent` in `startNativeTurn`                                 |
| `packages/contracts/src/rpc.ts`                                  | Add the four agent RPCs to the RPC group                                                                                                                     |
| `apps/server/src/ws.ts`                                          | Spread `forkDelegationAgentsRpcHandlers` into the handlers, with the thread model selection and the provider list                                            |
| `apps/server/src/ws.test.ts`                                     | Provide `forkDelegationAgentsLayerEmpty`                                                                                                                     |
| `apps/server/src/auth/RpcAuthorization.ts`                       | Read scope for the views, settings write scope for save and remove                                                                                           |
| `apps/server/src/observability/RpcInstrumentation.ts`            | `orchestration` aggregate for the four agent RPCs                                                                                                            |
| `apps/web/src/components/chat/V2LifecycleRow.tsx`                | `ForkAgentBadge` after the subagent row of a local child                                                                                                     |
| `apps/web/src/components/chat/ThreadRelationshipsControl.tsx`    | `ForkAgentBadge` in the Lineage section actions                                                                                                              |
| `apps/web/src/components/settings/ProviderSettingsPanel.tsx`     | `ForkDelegationAgentsSection` below the provider page                                                                                                        |
| `apps/server/src/provider/agentContextBudget.json`               | Account for the `agent` field on `delegate_task` (+26 bytes)                                                                                                 |

`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.fork.test.ts` tests that `forkAgent` reaches the Claude query options through `forkClaudeLaunch`.

## Turn off

Empty the `<stateDir>\agents` folder. No agent then resolves, and `delegate_task` works as upstream.
