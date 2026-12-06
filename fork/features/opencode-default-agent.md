# OpenCode default agent

This feature adds a per-instance setting that selects the OpenCode agent for normal turns.

## Problem

T3 Code switches the OpenCode session to the `build` agent at the start of every normal turn. For this reason, OpenCode ignores its own `default_agent` value, and a custom primary agent never stays the main agent.

## Setting

| Property            | Value                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------- |
| Field               | `providerInstances.<id>.config.defaultAgent`                                          |
| Type                | String. The value is trimmed.                                                         |
| Default when absent | Empty, which keeps the `build` agent                                                  |
| Settings UI         | **Settings > Providers > [OpenCode instance] > Default agent**                        |
| Agent names         | Run `opencode debug agents` (OpenCode 2), or look in `~/.config/opencode/agents/*.md` |

The field is a text field. The provider settings form has static select options only, and the provider status does not list OpenCode agents. A live select needs a new contract field, a status probe, and a new form control.

A change to the value replaces the provider instance, because the instance registry compares the full instance config.

## Behavior

1. A normal turn switches the session to the default agent. An empty setting uses `build`.
2. A plan turn still switches to `plan`.
3. Slash commands keep their own agent, because they use `session.command`.
4. Subagent sessions keep their own agent.
5. Title and commit message generation (`server/v2/textGeneration.ts`) does not use the default agent.
6. The permission rules for each runtime mode are session rules, so they apply to the default agent the same way as to `build`. The path allows of the default agent replace the path allows of `build`.

## Fallback

Before the switch, the adapter reads the agent list of the session directory. The list is cached for each directory while the OpenCode connection stays open.

- If the list does not contain the default agent, the turn uses `build`.
- If OpenCode rejects the switch with `InvalidRequestError`, the turn uses `build`.
- If the list does not load, the adapter tries the switch and lets OpenCode decide.

On a fallback, the thread shows a warning notice that names the missing agent, and the server log gets a warning. The turn continues.

## Files

| File                                                                      | Change                                                      |
| ------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `packages/provider-opencode/src/settings.ts`                              | `defaultAgent` field and form order                         |
| `packages/provider-opencode/src/server/driver.ts`                         | Passes `defaultAgent` to the v2 adapter                     |
| `packages/provider-opencode/src/server/v2/adapter.ts`                     | `agentFor`, `agentsIn`, `switchToTurnAgent`, warning notice |
| `apps/server/src/orchestration-v2/Adapters/OpenCode2AdapterV2.testkit.ts` | `defaultAgent` test option                                  |
| `apps/server/src/orchestration-v2/Adapters/OpenCode2AdapterV2.test.ts`    | Default agent, plan, empty setting, and fallback tests      |

The v1 OpenCode adapter (`server/adapter.ts`) does not read the setting. It sends no agent for a normal turn, so OpenCode uses its own `default_agent`.
