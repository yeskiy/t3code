import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { useAtomValue } from "@effect/atom-react";

import type { ForkDelegationTargetOption } from "~/fork/delegationTargets/delegationTargets.logic";
import { providersIgnoringCheckedAtAtom } from "~/state/server";

/** The environment's provider instances with the names that Settings shows for them. */
export const useForkProviderOptions = (
  environmentId: EnvironmentId,
): ReadonlyArray<ForkDelegationTargetOption> =>
  useAtomValue(providersIgnoringCheckedAtAtom(environmentId)).map((provider) => ({
    instanceId: provider.instanceId,
    displayName:
      provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.instanceId,
    driver: provider.driver,
  }));
