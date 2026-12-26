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

export function hubConnectionError(failure: HubFailure): ConnectionAttemptError {
  switch (failure) {
    case "sign-in":
      return new ConnectionBlockedError({
        reason: "authentication",
        detail: "Sign in to the hub again.",
      });
    case "refused":
    case "protocol":
      return new ConnectionBlockedError({
        reason: "configuration",
        detail: "The hub refused this connection. Check the hub address.",
      });
    case "wrong-pc":
      return new ConnectionBlockedError({
        reason: "configuration",
        detail: "This PC has a different key. If you reset it, scan its QR code again.",
      });
    case "pc-offline":
      return new ConnectionTransientError({
        reason: "endpoint-unavailable",
        detail: "This PC is offline or not connected to the hub.",
      });
    case "busy":
    case "unreachable":
      return new ConnectionTransientError({
        reason: "relay-unavailable",
        detail: "Cannot reach the hub.",
      });
  }
}
