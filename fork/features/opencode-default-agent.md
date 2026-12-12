# OpenCode default agent

Normal turns of the OpenCode 2 adapter use the default agent that OpenCode itself has: `default_agent` in the OpenCode config. T3 Code has no setting for it.

## Problem

Upstream T3 Code switches the OpenCode session to the `build` agent at the start of every normal turn. For this reason, OpenCode ignores its own `default_agent` value, and a custom primary agent never stays the main agent.

## Source of the default agent

The adapter reads the config of the session directory with `client.config.get({ location: { directory } })` (`GET /api/config`). The server returns the config layers in order, from the global config to the project config. The last layer that sets `default_agent` wins, so a project `opencode.json` can change the default.

| Property           | Value                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| Config key         | `default_agent` in `~/.config/opencode/opencode.json` or in a project `opencode.json`    |
| No `default_agent` | Normal turns use `build`, with no warning                                                |
| Cache              | One value for each directory while the OpenCode connection stays open                    |
| Read failure       | The turn uses `build`, and the server log gets a warning. The adapter reads again later. |
| Agent names        | Run `opencode debug agents`. Use a primary agent.                                        |

A change to `default_agent` takes effect for a directory after the OpenCode connection opens again, because the value is cached. The agent list cache (`agentsIn`) has the same rule.

OpenCode 2 does not set the agent of a new session from `default_agent`, and the agent list has no default field. For this reason, the adapter reads the config.

## Behavior

1. A normal turn switches the session to the OpenCode default agent.
2. A plan turn switches to `plan`. The next normal turn switches back to the OpenCode default agent.
3. Slash commands keep their own agent, because they use `session.command`.
4. Subagent sessions keep their own agent.
5. Title and commit message generation (`server/v2/textGeneration.ts`) does not use the default agent.
6. The permission rules for each runtime mode are session rules, so they apply to the default agent the same way as to `build`. The path allows of the default agent replace the path allows of `build`, also in the first rules of a new session.

## Fallback

Before the switch to a default agent other than `build` or `plan`, the adapter reads the agent list of the session directory. The list is cached for each directory while the OpenCode connection stays open.

- If the default agent is not a primary agent in the list (it is missing, hidden, or a subagent), the turn uses `build`.
- If OpenCode rejects the switch with `InvalidRequestError`, the turn uses `build`.
- If the list does not load, the adapter tries the switch and lets OpenCode decide.

On a fallback, the thread shows a warning notice that names the agent and the OpenCode config (`opencode.json`), and the server log gets a warning. The turn continues.

## Stored `defaultAgent` key

The OpenCode settings schema has no `defaultAgent` key. The schema ignores unknown keys, so a stored `providerInstances.<id>.config.defaultAgent` value decodes without an error and has no effect.

## Files

| File                                                                      | Change                                                                            |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `packages/provider-opencode/src/server/v2/adapter.ts`                     | `configuredAgent`, `defaultAgentIn`, `agentsIn`, `switchToTurnAgent`, warning     |
| `apps/server/src/orchestration-v2/Adapters/OpenCode2AdapterV2.testkit.ts` | `config` option: the mocked server answers `GET /api/config` with `default_agent` |
| `apps/server/src/orchestration-v2/Adapters/OpenCode2AdapterV2.test.ts`    | Default agent, plan and return, no default, fallback, and project config tests    |

The v1 OpenCode adapter (`server/adapter.ts`) sends no agent for a normal turn, so OpenCode uses its own `default_agent` there too.
