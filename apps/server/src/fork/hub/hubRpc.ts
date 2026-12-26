import { FORK_HUB_WS_METHODS, type ForkHubPushRegisterInput } from "@t3tools/contracts/forkHub";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import type { ForkHub } from "./ForkHub.ts";
import type { ForkHubPush } from "./ForkHubPush.ts";

export const forkHubRpcHandlers = (input: {
  readonly hub: ForkHub["Service"];
  readonly push: ForkHubPush["Service"];
  readonly session: AuthenticatedSession;
}) => ({
  [FORK_HUB_WS_METHODS.status]: () => input.hub.status,
  [FORK_HUB_WS_METHODS.update]: input.hub.update,
  [FORK_HUB_WS_METHODS.forget]: () => input.hub.forget,
  [FORK_HUB_WS_METHODS.pair]: () => input.hub.pair(input.session),
  [FORK_HUB_WS_METHODS.pushRegister]: (registration: ForkHubPushRegisterInput) =>
    input.push.register(input.session.sessionId, registration),
  [FORK_HUB_WS_METHODS.pushUnregister]: () => input.push.unregister(input.session.sessionId),
});
