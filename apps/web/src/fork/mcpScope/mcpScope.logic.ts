/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import {
  FORK_MCP_CORE_TOOLS,
  FORK_MCP_PRESET_GROUPS,
  FORK_MCP_SCOPE_PRESETS,
  FORK_MCP_TOOL_GROUPS,
  type ForkMcpProviderScope,
  type ForkMcpScopeMode,
  type ForkMcpScopePreset,
  type ForkMcpScopesPatch,
  type ForkMcpToolGroupDefinition,
  type ForkMcpToolGroupId,
  type ResolvedForkMcpScope,
  forkMcpProviderScopeForPreset,
  normalizeForkMcpProviderScope,
  resolveForkMcpProviderScope,
} from "@t3tools/contracts/forkMcpScope";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export interface ForkMcpPresetOption {
  readonly id: ForkMcpScopePreset;
  readonly label: string;
  readonly description: string;
}

export const FORK_MCP_PRESET_OPTIONS: ReadonlyArray<ForkMcpPresetOption> = [
  {
    id: "full",
    label: "Full",
    description: "All T3 MCP tool groups are available, subject to environment access settings.",
  },
  {
    id: "standard",
    label: "Standard",
    description:
      "Browser preview, HTML visuals, devices, worktrees, pull requests, issues, secrets, phone messages, and core tools.",
  },
  {
    id: "minimal",
    label: "Minimal",
    description:
      "Only core tools stay enabled so T3 Code can receive messages and structured output.",
  },
  {
    id: "off",
    label: "Off",
    description:
      "T3 Code does not attach its MCP server to this provider and blocks all tool calls.",
  },
];

export const FORK_MCP_MODE_LABELS: Readonly<Record<ForkMcpScopeMode, string>> = {
  full: "Full",
  standard: "Standard",
  minimal: "Minimal",
  off: "Off",
  custom: "Custom",
};

export function describeForkMcpScopeMode(mode: ForkMcpScopeMode): string {
  const preset = FORK_MCP_PRESET_OPTIONS.find((option) => option.id === mode);
  if (preset !== undefined) return `${preset.label}: ${preset.description}`;
  return "Custom: Only the selected tool groups and core tools are available.";
}

export function countEnabledForkMcpTools(stored: ForkMcpProviderScope | undefined): number {
  const resolved = resolveForkMcpProviderScope(stored);
  if (!resolved.enabled) return 0;
  return FORK_MCP_TOOL_GROUPS.filter((group) => resolved.groups[group.id]).reduce<number>(
    (total, group) =>
      total + group.tools.filter((tool) => !resolved.disabledTools.has(tool)).length,
    FORK_MCP_CORE_TOOLS.length,
  );
}

export type ForkMcpGroupToolState = "on" | "off" | "mixed";

export function forkMcpGroupToolState(
  resolved: ResolvedForkMcpScope,
  group: ForkMcpToolGroupDefinition,
): ForkMcpGroupToolState {
  if (!resolved.enabled || !resolved.groups[group.id]) return "off";
  return group.tools.some((tool) => resolved.disabledTools.has(tool)) ? "mixed" : "on";
}

/** A readable label from a tool name, such as "Pull request create" for pull_request_create. */
const TOOL_LABEL_ACRONYMS: Readonly<Record<string, string>> = {
  ci: "CI",
  html: "HTML",
  mcp: "MCP",
};

export function forkMcpToolLabel(tool: string): string {
  const words = tool
    .replace(/^t3_/u, "")
    .split("_")
    .map((word) => TOOL_LABEL_ACRONYMS[word] ?? word)
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function buildForkMcpResetPatch(instanceId: ProviderInstanceId): ForkMcpScopesPatch {
  return { [instanceId]: null };
}

export function buildForkMcpPresetPatch(
  instanceId: ProviderInstanceId,
  preset: ForkMcpScopePreset,
  currentStored?: ForkMcpProviderScope,
): ForkMcpScopesPatch {
  return {
    [instanceId]: forkMcpProviderScopeForPreset(preset, currentStored?.disabledTools ?? []),
  };
}

/** Turning a group on also turns its single tools back on; turning it off keeps the list. */
export function buildForkMcpGroupTogglePatch(
  instanceId: ProviderInstanceId,
  currentStored: ForkMcpProviderScope | undefined,
  groupId: ForkMcpToolGroupId,
  checked: boolean,
): ForkMcpScopesPatch {
  const current = resolveForkMcpProviderScope(currentStored);
  const baseGroups = current.enabled ? current.groups : FORK_MCP_PRESET_GROUPS.minimal;
  const nextGroups = { ...baseGroups, [groupId]: checked };
  const nextEnabled = current.enabled || checked;
  const groupTools = new Set(
    FORK_MCP_TOOL_GROUPS.find((group) => group.id === groupId)?.tools ?? [],
  );
  const nextDisabled = [...current.disabledTools].filter(
    (tool) => !checked || !groupTools.has(tool),
  );
  return {
    [instanceId]: normalizeForkMcpProviderScope(nextEnabled, nextGroups, nextDisabled),
  };
}

export function buildForkMcpToolTogglePatch(
  instanceId: ProviderInstanceId,
  currentStored: ForkMcpProviderScope | undefined,
  tool: string,
  checked: boolean,
): ForkMcpScopesPatch {
  const current = resolveForkMcpProviderScope(currentStored);
  const others = [...current.disabledTools].filter((name) => name !== tool);
  return {
    [instanceId]: normalizeForkMcpProviderScope(
      current.enabled,
      current.groups,
      checked ? others : [...others, tool],
    ),
  };
}

export function isForkMcpScopePreset(value: string): value is ForkMcpScopePreset {
  return (FORK_MCP_SCOPE_PRESETS as ReadonlyArray<string>).includes(value);
}
