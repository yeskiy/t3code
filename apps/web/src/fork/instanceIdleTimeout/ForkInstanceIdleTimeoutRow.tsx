/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import {
  FORK_INSTANCE_IDLE_TIMEOUT_DEFAULT_MINUTES,
  FORK_INSTANCE_IDLE_TIMEOUT_MAX_MINUTES,
  FORK_INSTANCE_IDLE_TIMEOUT_MIN_MINUTES,
  type ForkInstanceIdleTimeoutMinutes,
} from "@t3tools/contracts/forkInstanceIdleTimeout";
import { useState } from "react";

import { commitNumberFieldOnEnter } from "~/components/settings/commitNumberFieldOnEnter";
import { SaveMark, type SaveResult, useSaveFeedback } from "~/components/settings/SaveFeedback";
import { SettingResetButton, SettingsRow } from "~/components/settings/settingsLayout";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "~/components/ui/number-field";
import { normalizeForkInstanceIdleTimeoutMinutes } from "./instanceIdleTimeout.logic";

const DEFAULT_LABEL = `Default: ${FORK_INSTANCE_IDLE_TIMEOUT_DEFAULT_MINUTES} minutes`;

export function ForkInstanceIdleTimeoutRow({
  idPrefix,
  value,
  onCommit,
}: {
  readonly idPrefix: string;
  readonly value: number | undefined;
  readonly onCommit: (next: ForkInstanceIdleTimeoutMinutes | undefined) => SaveResult;
}) {
  const [field, setField] = useState({ saved: value, draft: value ?? null });
  if (field.saved !== value) setField({ saved: value, draft: value ?? null });
  const inputId = `${idPrefix}-idleTimeoutMinutes`;
  const save = useSaveFeedback();
  const commit = (minutes: ForkInstanceIdleTimeoutMinutes | undefined) =>
    save.track(onCommit(minutes));

  return (
    <SettingsRow
      title={
        <>
          <label htmlFor={inputId}>Keep idle process</label>
          <SaveMark status={save.status} />
        </>
      }
      description="How long T3 keeps the provider process after a turn ends. A longer time keeps MCP servers, such as a browser, open and uses more memory"
      status={value === undefined ? DEFAULT_LABEL : null}
      resetAction={
        value !== undefined ? (
          <SettingResetButton
            ariaLabel="Use the default idle time"
            tooltip={DEFAULT_LABEL}
            onClick={() => commit(undefined)}
          />
        ) : null
      }
      control={
        <div className="flex items-center gap-2">
          <NumberField
            id={inputId}
            value={field.draft}
            min={FORK_INSTANCE_IDLE_TIMEOUT_MIN_MINUTES}
            max={FORK_INSTANCE_IDLE_TIMEOUT_MAX_MINUTES}
            step={5}
            size="sm"
            className="w-32"
            onValueChange={(draft) => setField((current) => ({ ...current, draft }))}
            onValueCommitted={(next) => {
              const minutes = normalizeForkInstanceIdleTimeoutMinutes(next);
              setField((current) => ({ ...current, draft: minutes ?? null }));
              if (minutes !== value) commit(minutes);
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label="Decrease idle time" />
              <NumberFieldInput
                aria-label="Keep idle process, in minutes"
                placeholder={String(FORK_INSTANCE_IDLE_TIMEOUT_DEFAULT_MINUTES)}
                onKeyDown={commitNumberFieldOnEnter}
              />
              <NumberFieldIncrement aria-label="Increase idle time" />
            </NumberFieldGroup>
          </NumberField>
          <span className="text-xs text-muted-foreground">minutes</span>
        </div>
      }
    />
  );
}
