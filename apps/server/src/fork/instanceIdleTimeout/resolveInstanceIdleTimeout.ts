import { FORK_INSTANCE_IDLE_TIMEOUT_DEFAULT_MINUTES } from "@t3tools/contracts/forkInstanceIdleTimeout";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";

const MILLIS_PER_MINUTE = 60_000;

/** The instance value, or the fork default of 60 minutes when the instance has none. */
export function readInstanceIdleTimeoutMinutes(
  settings: Pick<ServerSettings, "providerInstances">,
  instanceId: ProviderInstanceId,
): number {
  return (
    (Object.hasOwn(settings.providerInstances, instanceId)
      ? settings.providerInstances[instanceId]?.idleTimeoutMinutes
      : undefined) ?? FORK_INSTANCE_IDLE_TIMEOUT_DEFAULT_MINUTES
  );
}

export function resolveInstanceIdleTimeoutMs(input: {
  readonly optionsIdleTimeoutMs?: number | undefined;
  readonly instanceIdleTimeoutMinutes?: number | undefined;
  readonly runtimeIdleTimeoutMs?: number | undefined;
  readonly supportsNativeResume: boolean;
  readonly defaultIdleTimeoutMs: number;
  readonly noNativeResumeIdleTimeoutMs: number;
}): number {
  const configuredMs =
    input.instanceIdleTimeoutMinutes !== undefined
      ? input.instanceIdleTimeoutMinutes * MILLIS_PER_MINUTE
      : undefined;
  const resolved =
    input.optionsIdleTimeoutMs ??
    configuredMs ??
    input.runtimeIdleTimeoutMs ??
    (input.supportsNativeResume ? input.defaultIdleTimeoutMs : input.noNativeResumeIdleTimeoutMs);
  return Math.max(1, resolved);
}
