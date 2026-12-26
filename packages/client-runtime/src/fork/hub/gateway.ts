/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { ForkHubAddress } from "@t3tools/contracts/forkHub";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import {
  type ConnectionAttemptError,
  ConnectionBlockedError,
  ConnectionTransientError,
} from "../../connection/model.ts";

export { forkHubNativeUrl, setForkHubNativeUrl } from "./nativeUrl.ts";

export interface HubEndpoint {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
}

export interface HubTransport {
  readonly prepare: (address: ForkHubAddress) => Effect.Effect<HubEndpoint, ConnectionAttemptError>;
  readonly disconnect: (address: ForkHubAddress) => Effect.Effect<void>;
}

/** Opens the encrypted channel to a PC. An app without a hub transport keeps the default. */
export class HubGateway extends Context.Reference<HubTransport>(
  "@t3tools/client-runtime/fork/hub/HubGateway",
  {
    defaultValue: () => ({
      prepare: () =>
        Effect.fail(
          new ConnectionBlockedError({
            // "unsupported" would also stop the other addresses of this PC.
            reason: "configuration",
            detail: "This app cannot connect through a hub.",
          }),
        ),
      disconnect: () => Effect.void,
    }),
  },
) {}

/** The failures of `HubConnectError` in the hub transport. */
export type HubFailure =
  | "sign-in"
  | "refused"
  | "pc-offline"
  | "busy"
  | "wrong-pc"
  | "unreachable"
  | "protocol";

const PHONE_NETWORK = {
  detail: "Cannot reach the hub.",
  step: "Check the internet connection of this phone.",
};
const HUB_ADDRESS = {
  detail: "The hub refused this connection. Check the hub address.",
  step: "Install an app that was built for the hub of this PC.",
};

/** The text of each failure, and what the user can do. */
export const HUB_FAILURE_TEXT: Readonly<
  Record<HubFailure, { readonly detail: string; readonly step: string }>
> = {
  "sign-in": {
    detail: "Sign in to the hub again.",
    step: "Open Settings, Environments, and select Sign in with Google.",
  },
  refused: HUB_ADDRESS,
  protocol: HUB_ADDRESS,
  "wrong-pc": {
    detail: "This PC has a different key. If you reset it, scan its QR code again.",
    step: "On the PC, open Settings, Sharing & access, and select Add phone.",
  },
  "pc-offline": {
    detail: "This PC is offline or not connected to the hub.",
    step: "Make sure that the PC is awake and T3 Code runs on it.",
  },
  busy: PHONE_NETWORK,
  unreachable: PHONE_NETWORK,
};

export function hubConnectionError(failure: HubFailure): ConnectionAttemptError {
  const { detail } = HUB_FAILURE_TEXT[failure];
  switch (failure) {
    case "sign-in":
      return new ConnectionBlockedError({ reason: "authentication", detail });
    case "refused":
    case "protocol":
    case "wrong-pc":
      return new ConnectionBlockedError({ reason: "configuration", detail });
    case "pc-offline":
      return new ConnectionTransientError({ reason: "endpoint-unavailable", detail });
    case "busy":
    case "unreachable":
      return new ConnectionTransientError({ reason: "relay-unavailable", detail });
  }
}
