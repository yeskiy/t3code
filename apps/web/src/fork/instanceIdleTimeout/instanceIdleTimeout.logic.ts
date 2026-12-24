import {
  FORK_INSTANCE_IDLE_TIMEOUT_MAX_MINUTES,
  FORK_INSTANCE_IDLE_TIMEOUT_MIN_MINUTES,
  type ForkInstanceIdleTimeoutMinutes,
} from "@t3tools/contracts/forkInstanceIdleTimeout";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";

/** A committed field value as whole minutes in range, or undefined for an empty field. */
export function normalizeForkInstanceIdleTimeoutMinutes(
  value: number | null,
): ForkInstanceIdleTimeoutMinutes | undefined {
  return value === null || !Number.isFinite(value)
    ? undefined
    : Math.min(
        FORK_INSTANCE_IDLE_TIMEOUT_MAX_MINUTES,
        Math.max(FORK_INSTANCE_IDLE_TIMEOUT_MIN_MINUTES, Math.round(value)),
      );
}

export function withForkInstanceIdleTimeoutMinutes(
  instance: ProviderInstanceConfig,
  minutes: ForkInstanceIdleTimeoutMinutes | undefined,
): ProviderInstanceConfig {
  const { idleTimeoutMinutes: _omit, ...rest } = instance;
  return minutes === undefined
    ? (rest as ProviderInstanceConfig)
    : ({ ...rest, idleTimeoutMinutes: minutes } as ProviderInstanceConfig);
}
