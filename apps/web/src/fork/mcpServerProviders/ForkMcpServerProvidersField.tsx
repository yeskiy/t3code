/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { XIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Label } from "~/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
  forkDelegationTargetRows,
  toggleForkDelegationTarget,
} from "~/fork/delegationTargets/delegationTargets.logic";
import type { ForkMcpServerChoiceState } from "./useForkMcpServerChoice";
import { useForkProviderOptions } from "./useForkProviderOptions";

/** "Available to" in the MCP server form: every provider, or the checked instances. */
export function ForkMcpServerProvidersField({
  environmentId,
  choice: { limited, instanceIds, setLimited, setInstanceIds },
}: {
  readonly environmentId: EnvironmentId;
  readonly choice: ForkMcpServerChoiceState;
}) {
  const { rows, missing } = forkDelegationTargetRows(
    instanceIds,
    useForkProviderOptions(environmentId),
  );
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label render={<span />}>Available to</Label>
        <ToggleGroup
          aria-label="Available to"
          value={[limited ? "selected" : "every"]}
          onValueChange={([picked]) => {
            if (picked === "every" || picked === "selected") setLimited(picked === "selected");
          }}
        >
          <ToggleGroupItem value="every">Every provider</ToggleGroupItem>
          <ToggleGroupItem value="selected">Selected providers</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {limited ? (
        <ul aria-label="Providers" className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {rows.map((row) => (
            <li key={row.instanceId} className="min-w-0">
              <label className="flex min-w-0 items-center gap-2 text-sm">
                <Checkbox
                  checked={row.checked}
                  onCheckedChange={(checked) =>
                    setInstanceIds(toggleForkDelegationTarget(instanceIds, row.instanceId, checked))
                  }
                />
                <span className="truncate">{row.displayName}</span>
              </label>
            </li>
          ))}
          {missing.map((instanceId) => (
            <li key={instanceId} className="flex min-w-0 items-center gap-2 text-sm">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-destructive"
                aria-label={`Remove ${instanceId}`}
                onClick={() =>
                  setInstanceIds(toggleForkDelegationTarget(instanceIds, instanceId, false))
                }
              >
                <XIcon aria-hidden />
              </Button>
              <span className="truncate">{instanceId}</span>
              <span className="shrink-0 text-xs text-muted-foreground">Not found</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
