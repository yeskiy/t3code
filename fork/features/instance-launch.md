# Claude Instance Launch Fields

Per-instance MCP config file merging and a pre-start prepare command for Claude provider instances.

## Problem

The PowerShell Claude wrapper previously handled two launch steps outside T3 Code: running the identity prepare script (TeamClaude pool, transcript editor, work settings sync, secret scanner check) and merging layered MCP JSON files into a single `--mcp-config` file. Moving both steps into Claude provider instance settings lets T3 Code run multiple Claude instances ("Claude" and "Claude (work)") directly without external wrapper syncing.

## Settings

Two Claude-only instance fields are added to `ClaudeSettings` (`packages/contracts/src/forkInstanceLaunch.ts`):

- **MCP config files (`mcpConfigFiles`)**: multi-line text field, one JSON file path per line. Blank lines and `#` comments are ignored. Leading `~` expands against the host home directory.
  - "Claude" (`claudeAgent`):
    - `C:\Users\eqwer\OneDrive\access\.claude\mcp\common.json`
    - `C:\Users\eqwer\OneDrive\access\.claude\mcp\personal.json`
  - "Claude (work)" (`claudeWork`):
    - `C:\Users\eqwer\OneDrive\access\.claude\mcp\common.json`
    - `C:\Users\eqwer\OneDrive\access\.claude\mcp\work.json`
- **Prepare command (`prepareCommand`)**: shell command string executed before each Claude process start.
  - "Claude" (`claudeAgent`): `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\eqwer\OneDrive\access\.claude\scripts\Prepare-Claude.ps1" -Identity personal`
  - "Claude (work)" (`claudeWork`): `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\eqwer\OneDrive\access\.claude\scripts\Prepare-Claude.ps1" -Identity work`

## Behavior

1. **Order in `openQuery`**: `ForkClaudeLaunchResolver.resolve` runs in `Effect.all` alongside `readClaudeAppendSystemPromptFile` and `resolveToolSearchOverride`, before any existing live Claude process is closed. A failure leaves the live process intact and fails the turn before the prompt reaches Claude.
2. **Prepare command**: if `prepareCommand` is non-empty, T3 runs it in a shell (`shell: true`, `extendEnv: false`) in the turn `cwd` (falling back to host home directory) with the instance environment. A per-instance `Semaphore.make(1)` lock serializes concurrent starts.
3. **Exit, timeout, and output tail**: the result follows the exit of the prepare command process, not the end of its output. T3 collects stdout and stderr while the process runs, and stops reading 1 s after the exit. The reason: a background service that the command starts can inherit the pipes and keep them open. The prepare command times out after 120 s. Scope cleanup signals the shell's process group on POSIX, and stops the process tree after a timeout on Windows. A non-zero exit fails the turn with `ForkPrepareCommandError` carrying the exit code and the last 20 lines of combined stdout/stderr, capped at 4096 bytes. T3 logs only `exitCode` and `durationMs` (never the command line, environment, or output).
4. **MCP file merge**: if `mcpConfigFiles` lists any files (prepended with any `--mcp-config` path from `launchArgs`), T3 reads each JSON file, requires an object `mcpServers` property, merges them in order so later files win, drops `t3-code`, and atomically writes `<stateDir>/fork/mcp/<instanceId>.json` only when its contents change. A missing, unreadable, invalid JSON, or write-failed file fails the turn with `ForkMcpConfigError` naming only the file path (never file contents).
5. **Query options**: `forkExtraArgsOption` sets `--mcp-config` to the merged file path and strips `disallowedTools`/`disallowed-tools` from `extraArgs` when the fork supplies `disallowedTools`; `forkDisallowedToolsOption` merges upstream and fork `disallowedTools` without duplicates; `appendText` is appended to `systemPrompt.append`.
6. **User MCP servers**: T3 settings can add MCP servers for an environment, a project, or a thread. `forkUserMcpServersOption` drops each of these servers whose name is in the merged instance file (`mcpServerNames`), so Claude never gets two servers with one name. The instance file entry wins.

## Delegate-only instructions

When a Claude instance disallows its native `Agent` tool via `--disallowedTools Agent` (or `--disallowed-tools Agent`), `ForkClaudeLaunchResolver.resolve` sets `nativeAgentOff: true`. In `makeClaudeQueryOptions`, `forkOrchestrationInstructions` (`apps/server/src/fork/instanceLaunch/forkOrchestrationInstructions.ts`) derives the orchestration text from upstream `T3_CODE_ORCHESTRATION_INSTRUCTIONS` without modifying `packages/provider-core/src/server/orchestrationInstructions.ts`:

- When `nativeAgentOff` is `false` (or `forkLaunch` is absent), it returns `T3_CODE_ORCHESTRATION_INSTRUCTIONS` unchanged.
- When `nativeAgentOff` is `true`, it replaces only the line starting with `- Subagents: use your native tool` with:
  `- Subagents: your native \`Agent\` tool is off. Use \`delegate_task\` for every subagent, in the foreground or the background. Set \`agent\` to a name from \`orchestrator_capabilities\` when one fits. Use \`mode:"wait"\` only when this turn needs the result. Workflow only when asked.`
- `forkOrchestrationInstructions.test.ts` asserts that upstream `T3_CODE_ORCHESTRATION_INSTRUCTIONS` contains exactly one line with that prefix, so an upstream wording change fails the test.
- Because the bullet text is model-facing, running the `mcp-tool-use` eval is a STOP step for owner approval.

## Hook points

- `packages/contracts/src/settings.ts:57-60`, `:872-887`: import, spread `ForkClaudeLaunchSettingsFields`, and append `FORK_CLAUDE_LAUNCH_SETTINGS_ORDER` to `ClaudeSettings`.
- `apps/web/src/components/settings/ProviderSettingsForm.tsx`: a multi-line field uses `ForkDraftTextarea` (`apps/web/src/fork/instanceLaunch/`), which saves once when the field loses focus.
- `packages/contracts/package.json`: `./forkInstanceLaunch` entry in `exports`.
- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`:
  1. `:225-226`, `:248-256`: import helpers and types from `ForkClaudeLaunch.ts` and `forkOrchestrationInstructions.ts`.
  2. `:2593-2594`: `forkLaunch?: ForkClaudeLaunch` on `makeClaudeQueryOptions` input.
  3. `:2708-2709`: `...forkDisallowedToolsOption(input.disallowedTools, input.forkLaunch)`.
  4. `:2749-2750`: `forkOrchestrationInstructions(input.forkLaunch?.nativeAgentOff === true)` for the orchestration instructions when `mcpServers` is set.
  5. `:2757-2758`: append `input.forkLaunch.appendText` in `systemPrompt.append`.
  6. `:2774-2775`: `...forkExtraArgsOption(extraArgs, input.forkLaunch)`.
  7. `:6052-6053`: `forkClaudeLaunch?: ForkClaudeLaunchResolver` on `ClaudeAdapterOptions`.
  8. `:13785-13799`: resolve `forkLaunch` in `openQuery` `Effect.all` before closing the live query.
  9. `:13868-13869`: pass `forkLaunch` into `makeClaudeQueryOptions`.
  10. `:15920-15926`: create `forkClaudeLaunch` via `makeForkClaudeLaunchResolver` in `createClaudeAdapter`.
- `packages/provider-core/src/server/failure.ts:135-137`: surface `ForkMcpConfigError` and `ForkPrepareCommandError` messages through `curatedCauseMessages`.
- `apps/server/src/orchestration-v2/ProviderTurnStartService.ts:170-172`: treat `ForkMcpConfigError` and `ForkPrepareCommandError` as `refusedBeforePrompt`.
- `apps/server/src/provider/ProviderInstanceRegistry.test.ts:117-119`: include default empty strings for the two new `ClaudeSettings` fields in the test helper.

## Turn off

Leave both **MCP config files** and **Prepare command** empty on the Claude provider instance, and omit `Agent` from `--disallowedTools` in launch args. With those unset, `resolve` runs no command, writes no MCP file, and leaves upstream orchestration instructions unchanged.
