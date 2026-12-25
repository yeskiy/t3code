/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useState } from "react";
import {
  FORK_MCP_CORE_TOOLS,
  FORK_MCP_TOOL_GROUPS,
  type ForkMcpScopes,
  type ForkMcpScopesPatch,
  resolveForkMcpProviderScope,
} from "@t3tools/contracts/forkMcpScope";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import {
  FORK_MCP_MODE_LABELS,
  FORK_MCP_PRESET_OPTIONS,
  buildForkMcpGroupTogglePatch,
  buildForkMcpPresetPatch,
  buildForkMcpResetPatch,
  buildForkMcpToolTogglePatch,
  countEnabledForkMcpTools,
  describeForkMcpScopeMode,
  forkMcpGroupToolState,
  forkMcpToolLabel,
  isForkMcpScopePreset,
} from "./mcpScope.logic";

export interface ForkMcpScopeProviderItem {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
}

export interface ForkMcpScopeSectionProps {
  readonly providers: ReadonlyArray<ForkMcpScopeProviderItem>;
  readonly defaultInstanceId?: ProviderInstanceId | undefined;
  readonly scopes: ForkMcpScopes;
  readonly disabled: boolean;
  readonly onUpdateScopes: (patch: ForkMcpScopesPatch) => void;
}

export function ForkMcpScopeSection({
  providers,
  defaultInstanceId,
  scopes,
  disabled,
  onUpdateScopes,
}: ForkMcpScopeSectionProps) {
  const [selectedId, setSelectedId] = useState<ProviderInstanceId | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());

  if (providers.length === 0) return null;

  const activeProvider =
    providers.find((provider) => provider.instanceId === selectedId) ??
    providers.find((provider) => provider.instanceId === defaultInstanceId) ??
    providers[0]!;
  const stored = scopes[activeProvider.instanceId];
  const resolved = resolveForkMcpProviderScope(stored);
  const enabledToolCount = countEnabledForkMcpTools(stored);
  const hasPicker = providers.length > 1;
  const resetAction =
    stored !== undefined && !disabled ? (
      <SettingResetButton
        ariaLabel={`Reset ${activeProvider.label} integration to Full`}
        onClick={() => onUpdateScopes(buildForkMcpResetPatch(activeProvider.instanceId))}
      />
    ) : null;

  return (
    <SettingsSection id="fork-agent-integration" title="Agent integration">
      {hasPicker ? (
        <SettingsRow
          title="Provider"
          description="Choose how much of the T3 Code MCP server this provider receives. Disabled tools are hidden and rejected on the server."
          resetAction={resetAction}
          control={
            <div className="w-full sm:w-56">
              <Select
                value={activeProvider.instanceId}
                onValueChange={(next) => {
                  if (typeof next !== "string") return;
                  const match = providers.find((provider) => provider.instanceId === next);
                  if (match) setSelectedId(match.instanceId);
                }}
              >
                <SelectTrigger size="sm" aria-label="Provider for agent integration">
                  <SelectValue>
                    {`${activeProvider.label} (${FORK_MCP_MODE_LABELS[resolved.mode]})`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {providers.map((provider) => {
                    const providerMode = resolveForkMcpProviderScope(
                      scopes[provider.instanceId],
                    ).mode;
                    return (
                      <SelectItem
                        hideIndicator
                        key={provider.instanceId}
                        value={provider.instanceId}
                      >
                        {`${provider.label} (${FORK_MCP_MODE_LABELS[providerMode]})`}
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            </div>
          }
        />
      ) : null}

      <SettingsRow
        resetAction={hasPicker ? null : resetAction}
        title={
          <span className="inline-flex items-center gap-2">
            <span>Integration preset</span>
            <Badge variant={resolved.mode === "off" ? "warning" : "secondary"} size="sm">
              {`${FORK_MCP_MODE_LABELS[resolved.mode]} (${enabledToolCount} tools)`}
            </Badge>
          </span>
        }
        description={
          resolved.disabledTools.size === 0
            ? describeForkMcpScopeMode(resolved.mode)
            : `${describeForkMcpScopeMode(resolved.mode)} ${resolved.disabledTools.size} single ${resolved.disabledTools.size === 1 ? "tool is" : "tools are"} off in every preset.`
        }
        control={
          <div inert={disabled} aria-disabled={disabled || undefined}>
            <ToggleGroup
              aria-label="Integration preset"
              value={resolved.mode === "custom" ? [] : [resolved.mode]}
              onValueChange={(values) => {
                const next = values[0];
                if (typeof next === "string" && isForkMcpScopePreset(next)) {
                  onUpdateScopes(buildForkMcpPresetPatch(activeProvider.instanceId, next, stored));
                }
              }}
            >
              {FORK_MCP_PRESET_OPTIONS.map((option) => (
                <Toggle key={option.id} value={option.id} disabled={disabled}>
                  {option.label}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
        }
      />

      <SettingsRow
        title={
          <span className="inline-flex items-center gap-2">
            <span>Core tools</span>
            <Badge variant="outline" size="sm">
              {resolved.enabled ? `${FORK_MCP_CORE_TOOLS.length} always on` : "Off"}
            </Badge>
          </span>
        }
        description={
          resolved.enabled
            ? `Always active while MCP is enabled: ${FORK_MCP_CORE_TOOLS.join(", ")}. Switch to Off to remove the T3 MCP server completely.`
            : "T3 MCP is turned off for this provider. New sessions start without the T3 MCP server, and live calls are rejected."
        }
      />

      {FORK_MCP_TOOL_GROUPS.map((group) => {
        const state = forkMcpGroupToolState(resolved, group);
        const groupOn = state !== "off";
        const expanded = expandedGroups.has(group.id);
        return (
          <SettingsRow
            key={group.id}
            title={
              <span className="inline-flex items-center gap-2">
                <span>{group.label}</span>
                <Badge variant="outline" size="sm">
                  {state === "mixed"
                    ? `${group.tools.filter((tool) => !resolved.disabledTools.has(tool)).length} of ${group.tools.length}`
                    : String(group.tools.length)}
                </Badge>
              </span>
            }
            description={
              <span className="block space-y-1">
                <span className="block">{group.description}</span>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? "Hide" : "Show"} ${group.label} tools`}
                  className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  onClick={() =>
                    setExpandedGroups((current) =>
                      current.has(group.id)
                        ? new Set([...current].filter((id) => id !== group.id))
                        : new Set([...current, group.id]),
                    )
                  }
                >
                  {expanded ? "Hide tools" : "Show tools"}
                </button>
              </span>
            }
            control={
              <Checkbox
                checked={state === "on"}
                indeterminate={state === "mixed"}
                disabled={disabled}
                aria-label={`${group.label} tools for ${activeProvider.label}`}
                onCheckedChange={(nextChecked) => {
                  onUpdateScopes(
                    buildForkMcpGroupTogglePatch(
                      activeProvider.instanceId,
                      stored,
                      group.id,
                      state === "mixed" || Boolean(nextChecked),
                    ),
                  );
                }}
              />
            }
          >
            {expanded ? (
              <ul className="grid gap-1.5 pt-1 pb-2 pl-1 sm:grid-cols-2">
                {group.tools.map((tool) => (
                  <li key={tool}>
                    <label className="flex items-center gap-2 text-xs">
                      <Checkbox
                        checked={groupOn && !resolved.disabledTools.has(tool)}
                        disabled={disabled || !groupOn}
                        aria-label={`${tool} for ${activeProvider.label}`}
                        onCheckedChange={(nextChecked) =>
                          onUpdateScopes(
                            buildForkMcpToolTogglePatch(
                              activeProvider.instanceId,
                              stored,
                              tool,
                              Boolean(nextChecked),
                            ),
                          )
                        }
                      />
                      <span className="font-mono text-foreground">{tool}</span>
                      <span className="truncate text-muted-foreground">
                        {forkMcpToolLabel(tool)}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}
