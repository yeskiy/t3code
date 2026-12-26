import { FORK_HUB_WS_METHODS, ForkHubError } from "@t3tools/contracts/forkHub";
import * as Effect from "effect/Effect";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import type { ForkHub } from "./ForkHub.ts";

// This server cannot send alerts through the hub, so it refuses each registration.
const noAlerts = () => Effect.fail(new ForkHubError({ reason: "registration" }));

export const forkHubRpcHandlers = (input: {
  readonly hub: ForkHub["Service"];
  readonly session: AuthenticatedSession;
}) => ({
  [FORK_HUB_WS_METHODS.status]: () => input.hub.status,
  [FORK_HUB_WS_METHODS.update]: input.hub.update,
  [FORK_HUB_WS_METHODS.forget]: () => input.hub.forget,
  [FORK_HUB_WS_METHODS.pair]: () => input.hub.pair(input.session),
  [FORK_HUB_WS_METHODS.pushRegister]: noAlerts,
  [FORK_HUB_WS_METHODS.pushUnregister]: noAlerts,
});
