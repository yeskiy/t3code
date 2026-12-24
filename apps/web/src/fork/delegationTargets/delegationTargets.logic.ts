import type { ForkAllowedDelegationTargets } from "@t3tools/contracts/forkDelegationTargets";
import type {
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";

export type ForkDelegationTargetsMode = "any" | "none" | "selected";

export interface ForkDelegationTargetOption {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly driver: ProviderDriverKind;
}

export interface ForkDelegationTargetRow extends ForkDelegationTargetOption {
  readonly checked: boolean;
}

export function forkDelegationTargetsMode(
  value: ReadonlyArray<ProviderInstanceId> | undefined,
): ForkDelegationTargetsMode {
  return value === undefined ? "any" : value.length === 0 ? "none" : "selected";
}

/** Maps a mode choice to the stored value; "selected" starts with every existing instance. */
export function forkDelegationTargetsForMode(
  mode: ForkDelegationTargetsMode,
  options: ReadonlyArray<ForkDelegationTargetOption>,
): ForkAllowedDelegationTargets | undefined {
  return mode === "any" ? undefined : mode === "none" ? [] : options.map((o) => o.instanceId);
}

export function toggleForkDelegationTarget(
  value: ReadonlyArray<ProviderInstanceId>,
  instanceId: ProviderInstanceId,
  checked: boolean,
): ForkAllowedDelegationTargets {
  return checked
    ? value.includes(instanceId)
      ? value
      : [...value, instanceId]
    : value.filter((id) => id !== instanceId);
}

export function forkDelegationTargetRows(
  value: ReadonlyArray<ProviderInstanceId>,
  options: ReadonlyArray<ForkDelegationTargetOption>,
): {
  readonly rows: ReadonlyArray<ForkDelegationTargetRow>;
  readonly missing: ReadonlyArray<ProviderInstanceId>;
} {
  const known = new Set(options.map((option) => option.instanceId));
  return {
    rows: options.map((option) => ({ ...option, checked: value.includes(option.instanceId) })),
    missing: value.filter((id) => !known.has(id)),
  };
}

export function withForkAllowedDelegationTargets(
  instance: ProviderInstanceConfig,
  targets: ForkAllowedDelegationTargets | undefined,
): ProviderInstanceConfig {
  const { allowedDelegationTargets: _omit, ...rest } = instance;
  return targets === undefined
    ? (rest as ProviderInstanceConfig)
    : ({ ...rest, allowedDelegationTargets: targets } as ProviderInstanceConfig);
}
