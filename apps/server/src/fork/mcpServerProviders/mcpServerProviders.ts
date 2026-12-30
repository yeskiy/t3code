import type { ForkMcpServerProviders } from "@t3tools/contracts/forkMcpServerProviders";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";

import { deriveProviderInstanceConfigMap } from "../../provider/ProviderInstanceRegistryHydration.ts";

/** The stored choices of these servers, or nothing while every provider gets all of them. */
export const forkMcpChoicesOf = (
  { forkMcpServerProviders }: Pick<ServerSettings, "forkMcpServerProviders">,
  servers: Readonly<Record<string, unknown>>,
): { readonly providers?: ForkMcpServerProviders } => {
  const chosen = Object.entries(forkMcpServerProviders).filter(([name]) =>
    Object.hasOwn(servers, name),
  );
  return chosen.length === 0 ? {} : { providers: Object.fromEntries(chosen) };
};

/** The instance ids an agent gave, checked against the configured ones. */
export function readForkMcpProviders(
  settings: ServerSettings,
  ids: ReadonlyArray<string>,
): { readonly providers: ReadonlyArray<ProviderInstanceId> } | { readonly problem: string } {
  const configured = Object.keys(deriveProviderInstanceConfigMap(settings));
  const unknown = ids.filter((id) => !configured.includes(id));
  return unknown.length > 0
    ? {
        problem: `Unknown provider instance: ${unknown.join(", ")}. Valid: ${configured.join(", ")}.`,
      }
    : {
        providers: configured
          .filter((id) => ids.includes(id))
          .map((id) => ProviderInstanceId.make(id)),
      };
}
