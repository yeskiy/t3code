# Per-instance idle process timeout

This feature adds a per-instance setting that controls how long T3 keeps an idle provider process alive after a turn ends.

## Problem

Upstream T3 releases an idle provider process after 2 minutes when the provider supports native resume, or after 30 minutes when it does not. A short idle timeout closes stdio Model Context Protocol (MCP) servers attached to that process, such as a Playwright browser, between turns.

## Setting

The optional `idleTimeoutMinutes` field lives on the provider instance envelope (`ProviderInstanceConfig` in `packages/contracts/src/providerInstance.ts`), so it applies to every provider driver.

| Property            | Value                                                                        |
| ------------------- | ---------------------------------------------------------------------------- |
| Field               | `providerInstances.<id>.idleTimeoutMinutes`                                  |
| Type                | Optional integer from 1 to 1440 (1 minute to 24 hours)                       |
| Default when absent | 60 minutes for every instance (`FORK_INSTANCE_IDLE_TIMEOUT_DEFAULT_MINUTES`) |
| Settings UI         | **Settings > Providers > [Instance] > Runtime > Keep idle process**          |

The Settings row has a number field with a stepper (steps of 5) and a "minutes" unit. An empty field shows "Default: 60 minutes". The reset button clears the value. A typed value outside 1 to 1440 is moved to the nearest limit.

## Behavior

1. `ProviderSessionManagerV2` resolves the idle timeout in `idleTimeoutFor(runtime)` with this priority order:
   1. `options.idleTimeoutMs` when tests pass an explicit layer option.
   2. `providerInstances[runtime.instanceId].idleTimeoutMinutes * 60_000` when the instance sets a value, or 60 minutes when it does not. `readInstanceIdleTimeoutMinutes` returns the default. The 60 minutes also apply when the settings cannot be read.
   3. Only without a `ServerSettingsService` (some tests): `runtime.idleTimeoutMs` when the adapter sets its own value (Pi sets 30 minutes to keep its prompt cache warm), then the upstream default of 2 minutes with native resume or 30 minutes without it.
2. `ProviderSessionManagerV2` reads the setting live from `ServerSettingsService` on each idle schedule, defer recheck, and idle thread unload.
3. While a thread is open in a client, upstream keeps an idle Claude or Codex process for up to 8 minutes. A value below 8 minutes has full effect only when no client shows the thread.
4. `ProviderInstanceRegistry` excludes `idleTimeoutMinutes` from `runtimeEqual`, so changing the value in Settings does not close or restart live provider instances.
5. Forced closes through `ProviderSessionManager.detach` (such as settling a thread) stay unchanged.

## Release of a finished delegate

When a delegated child has its result and no unawaited background work, `Orchestrator.releaseFinishedDelegateSessions` detaches its per-thread provider session. This close does not use the idle timer, so `idleTimeoutMinutes` has no effect on it.

`delegatedTaskProgress` skips a monitor wake run (a run that a `monitor` notification with outcome `updated` started), because such a run is not the work of the task. The child process still runs that turn, however. For this reason, the release also waits until the child has no active run (`isActiveRun`). The idle timer then releases the process after that run ends.

## Hook points

| File                                                              | Change                                                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `packages/contracts/src/providerInstance.ts`                      | Spread `ForkInstanceIdleTimeoutFields` into `ProviderInstanceConfig`.                                  |
| `packages/contracts/package.json`                                 | `./forkInstanceIdleTimeout` entry in `exports`.                                                        |
| `apps/server/src/orchestration-v2/ProviderSessionManager.ts`      | Resolve `idleTimeoutFor(runtime)` from `ServerSettingsService` through `resolveInstanceIdleTimeoutMs`. |
| `apps/server/src/orchestration-v2/Orchestrator.ts`                | Keep a finished delegate's session while the child has an active run.                                  |
| `apps/server/src/provider/ProviderInstanceRegistry.ts`            | Exclude `idleTimeoutMinutes` in `withoutPresentation` so edits do not restart live instances.          |
| `apps/server/src/orchestration-v2/ProviderSessionManager.test.ts` | One upstream test waits 60 minutes, not 2, for the idle close.                                         |
| `apps/web/src/components/settings/ProviderInstanceCard.tsx`       | Mount `ForkInstanceIdleTimeoutRow` in the Runtime section for every instance.                          |

## Turn off

Clear **Keep idle process** on the provider instance, or remove `idleTimeoutMinutes` from `providerInstances.<id>` in `settings.json`. T3 then uses the 60-minute default. To get the upstream 2-minute or 30-minute default back, make `readInstanceIdleTimeoutMinutes` return `undefined` for an instance without a value.
