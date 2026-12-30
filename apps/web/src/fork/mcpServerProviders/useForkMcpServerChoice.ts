import type { McpServerFormMode } from "@t3tools/client-runtime/mcp-server-form";
import { forkMcpServerChoice } from "@t3tools/contracts/forkMcpServerProviders";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { useState } from "react";

import { forkMcpServerNote, withForkMcpServerChoice } from "./mcpServerProviders.logic";

export interface ForkMcpServerChoiceState {
  readonly limited: boolean;
  /** The checked instances, kept while "Every provider" is selected. */
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly setLimited: (limited: boolean) => void;
  readonly setInstanceIds: (instanceIds: ReadonlyArray<ProviderInstanceId>) => void;
  readonly note: string | null;
  readonly withChoice: (patch: ServerSettingsPatch, name: string) => ServerSettingsPatch;
}

/** The provider choice of a server form, from when it opened until it saves. */
export function useForkMcpServerChoice(
  mode: McpServerFormMode,
  settings: ServerSettings | null,
): ForkMcpServerChoiceState {
  const [edited, setEdited] = useState(false);
  const [{ limited, instanceIds }, setChoice] = useState(() => {
    const stored =
      mode.kind === "edit" && settings !== null
        ? forkMcpServerChoice(settings, mode.name)
        : undefined;
    return { limited: stored !== undefined, instanceIds: stored ?? [] };
  });
  const change = (next: Partial<{ limited: boolean; instanceIds: typeof instanceIds }>) => {
    setEdited(true);
    setChoice((current) => ({ ...current, ...next }));
  };
  const choice = limited ? instanceIds : undefined;
  return {
    limited,
    instanceIds,
    setLimited: (next) => change({ limited: next }),
    setInstanceIds: (next) => change({ instanceIds: next }),
    note: forkMcpServerNote(mode, choice),
    // An edit that left the field alone keeps a choice that another client saved meanwhile.
    withChoice: (patch, name) =>
      mode.kind === "edit" && !edited
        ? patch
        : withForkMcpServerChoice(patch, name, choice, settings),
  };
}
