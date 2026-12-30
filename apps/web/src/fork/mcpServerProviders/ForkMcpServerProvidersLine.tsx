import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { forkMcpServerChoice } from "@t3tools/contracts/forkMcpServerProviders";
import { useAtomValue } from "@effect/atom-react";

import { serverEnvironment } from "~/state/server";
import { forkMcpServerProvidersLine } from "./mcpServerProviders.logic";
import { useForkProviderOptions } from "./useForkProviderOptions";

/** Names the providers of a server that not every provider gets. */
export function ForkMcpServerProvidersLine({
  environmentId,
  name,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
}) {
  const choice = useAtomValue(serverEnvironment.settingsValueAtom(environmentId), (settings) =>
    settings === null ? undefined : forkMcpServerChoice(settings, name),
  );
  const line = forkMcpServerProvidersLine(choice, useForkProviderOptions(environmentId));
  return line === null ? null : <p className="text-xs break-words text-muted-foreground">{line}</p>;
}
