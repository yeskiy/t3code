/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { McpServerFormMode } from "@t3tools/client-runtime/mcp-server-form";
import { forkMcpServerChoice } from "@t3tools/contracts/forkMcpServerProviders";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";

/** The instances that get a server; undefined is every provider. */
export type ForkMcpServerChoice = ReadonlyArray<ProviderInstanceId> | undefined;

const sameChoice = (left: ForkMcpServerChoice, right: ForkMcpServerChoice) =>
  left === undefined || right === undefined
    ? left === right
    : left.length === right.length && left.every((id) => right.includes(id));

/** Adds the choice to a server's save when it differs from the stored one. */
export function withForkMcpServerChoice(
  patch: ServerSettingsPatch,
  name: string,
  choice: ForkMcpServerChoice,
  settings: ServerSettings | null,
): ServerSettingsPatch {
  return sameChoice(choice, settings === null ? undefined : forkMcpServerChoice(settings, name))
    ? patch
    : { ...patch, forkMcpServerProviders: { [name]: choice ?? null } };
}

/** What the dialog says about who gets the server, or null for the upstream note. */
export function forkMcpServerNote(
  mode: McpServerFormMode,
  choice: ForkMcpServerChoice,
): string | null {
  if (choice === undefined) return null;
  const project = mode.kind === "edit" && mode.projectId !== undefined;
  const note =
    choice.length === 0
      ? "No provider gets it"
      : project
        ? "Only the selected providers get it, in this project"
        : "Only the selected providers get it";
  return mode.kind === "import" ? `${note}. The agent's own config stays as it is` : note;
}

/** The line under a server in Settings, or null when every provider gets it. */
export function forkMcpServerProvidersLine(
  choice: ForkMcpServerChoice,
  options: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly displayName: string }>,
): string | null {
  if (choice === undefined) return null;
  if (choice.length === 0) return "Not available to any provider";
  const names = choice.map(
    (id) => options.find((option) => option.instanceId === id)?.displayName ?? id,
  );
  return `Available to ${names.join(", ")}`;
}
