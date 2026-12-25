/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkAllowedDelegationTargets } from "@t3tools/contracts/forkDelegationTargets";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useAtomValue } from "@effect/atom-react";
import { AlertTriangleIcon, XIcon } from "lucide-react";

import { SaveMark, type SaveResult, useSaveFeedback } from "~/components/settings/SaveFeedback";
import { SettingResetButton, SettingsRow } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import {
  type ForkDelegationTargetOption,
  type ForkDelegationTargetsMode,
  forkDelegationTargetRows,
  forkDelegationTargetsForMode,
  forkDelegationTargetsMode,
  toggleForkDelegationTarget,
} from "./delegationTargets.logic";

const MODE_LABELS: Record<ForkDelegationTargetsMode, string> = {
  any: "Any",
  selected: "Selected",
  none: "None",
};

const MODE_DESCRIPTIONS: Record<ForkDelegationTargetsMode, string> = {
  any: "This instance can delegate to any provider instance",
  selected: "This instance can delegate only to the checked instances",
  none: "This instance cannot delegate",
};

const NO_OPTIONS: ReadonlyArray<ForkDelegationTargetOption> = [];

export function ForkDelegationTargetsRow({
  idPrefix,
  value,
  options,
  selfInstanceId,
  onCommit,
}: {
  readonly idPrefix: string;
  readonly value: ReadonlyArray<ProviderInstanceId> | undefined;
  readonly options: ReadonlyArray<ForkDelegationTargetOption>;
  readonly selfInstanceId?: ProviderInstanceId | undefined;
  readonly onCommit: (next: ForkAllowedDelegationTargets | undefined) => SaveResult;
}) {
  const save = useSaveFeedback();
  const commit = (next: ForkAllowedDelegationTargets | undefined) => save.track(onCommit(next));
  const mode = forkDelegationTargetsMode(value);
  const { rows, missing } = forkDelegationTargetRows(value ?? [], options);
  const listId = `${idPrefix}-allowedDelegationTargets`;

  return (
    <SettingsRow
      title={
        <>
          Allowed delegation targets
          <SaveMark status={save.status} />
        </>
      }
      description={MODE_DESCRIPTIONS[mode]}
      resetAction={
        value !== undefined ? (
          <SettingResetButton
            ariaLabel="Allow any delegation target"
            tooltip="Allow any instance"
            onClick={() => commit(undefined)}
          />
        ) : null
      }
      control={
        <ToggleGroup
          aria-label="Allowed delegation targets"
          aria-controls={mode === "selected" ? listId : undefined}
          value={[mode]}
          onValueChange={(next) => {
            const picked = next[0];
            if (picked === "any" || picked === "selected" || picked === "none") {
              if (picked !== mode) commit(forkDelegationTargetsForMode(picked, options));
            }
          }}
        >
          {(["any", "selected", "none"] as const).map((item) => (
            <Toggle key={item} value={item}>
              {MODE_LABELS[item]}
            </Toggle>
          ))}
        </ToggleGroup>
      }
    >
      {mode === "selected" ? (
        <ul
          id={listId}
          aria-label="Delegation targets"
          className="mt-3 mb-2 divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-background/40"
        >
          {rows.map((row) => (
            <li key={row.instanceId}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent/40">
                <Checkbox
                  checked={row.checked}
                  onCheckedChange={(checked) =>
                    commit(toggleForkDelegationTarget(value ?? [], row.instanceId, checked))
                  }
                />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm text-foreground">{row.displayName}</span>
                    {row.instanceId === selfInstanceId ? (
                      <Badge variant="secondary" size="sm">
                        This instance
                      </Badge>
                    ) : null}
                  </span>
                  <span className="block truncate font-mono text-2xs text-muted-foreground">
                    {row.instanceId}
                  </span>
                </span>
                <Badge variant="outline" size="sm">
                  {PROVIDER_DISPLAY_NAMES[row.driver] ?? row.driver}
                </Badge>
              </label>
            </li>
          ))}
          {missing.map((instanceId) => (
            <li
              key={instanceId}
              className="flex items-center gap-3 bg-warning/6 px-3 py-2 text-warning-foreground"
            >
              <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm">Instance not found</span>
                <span className="block truncate font-mono text-2xs opacity-80">{instanceId}</span>
              </span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${instanceId}`}
                onClick={() => commit(toggleForkDelegationTarget(value ?? [], instanceId, false))}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsRow>
  );
}

/** Reads the live instance list of the environment, so the picker shows default slots too. */
export function ForkDelegationTargetsField(props: {
  readonly environmentId: EnvironmentId | undefined;
  readonly idPrefix: string;
  readonly selfInstanceId: ProviderInstanceId;
  readonly value: ReadonlyArray<ProviderInstanceId> | undefined;
  readonly onCommit: (next: ForkAllowedDelegationTargets | undefined) => SaveResult;
}) {
  return props.environmentId === undefined ? (
    <ForkDelegationTargetsRow {...props} options={NO_OPTIONS} />
  ) : (
    <ForkDelegationTargetsLive {...props} environmentId={props.environmentId} />
  );
}

function ForkDelegationTargetsLive(
  props: Parameters<typeof ForkDelegationTargetsField>[0] & {
    readonly environmentId: EnvironmentId;
  },
) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(props.environmentId));
  return (
    <ForkDelegationTargetsRow
      {...props}
      options={providers.map((provider) => ({
        instanceId: provider.instanceId,
        displayName:
          provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.instanceId,
        driver: provider.driver,
      }))}
    />
  );
}
