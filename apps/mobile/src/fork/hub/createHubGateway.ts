import {
  type ConnectionAttemptError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import {
  hubConnectionError,
  type HubEndpoint,
  type HubFailure,
  type HubTransport,
} from "@t3tools/client-runtime/fork-hub";
import type { EncryptedHubClient } from "@t3tools/fork-hub-transport/client";
import { type HubAddress, HubConnectError } from "@t3tools/fork-hub-transport/protocol";
import * as Effect from "effect/Effect";

export type HubState = "ok" | "sign-in" | "unreachable";

export interface HubGatewayParts {
  readonly transport: Pick<EncryptedHubClient, "register" | "open" | "disconnect">;
  /** The only hub that this build uses. */
  readonly hubUrl: string;
  /** Loads the encryption and the phone key. It rejects when the key cannot be read. */
  readonly prepare: () => Promise<void>;
  readonly onState: (state: HubState) => void;
  /** Serves the addresses that native code loads. */
  readonly bridge: {
    readonly open: (route: string) => Promise<void>;
    readonly close: (route: string) => void;
  };
}

const HUB_STATE: Partial<Record<HubFailure, HubState>> = {
  "sign-in": "sign-in",
  busy: "unreachable",
  unreachable: "unreachable",
};

export function createHubGateway(parts: HubGatewayParts): HubTransport {
  const connect = async (address: HubAddress): Promise<HubEndpoint> => {
    if (address.hubUrl !== parts.hubUrl) throw new HubConnectError("refused", null);
    await parts.prepare();
    const urls = parts.transport.register(address);
    await parts.transport.open(address.route);
    await parts.bridge.open(address.route);
    return urls;
  };
  const attemptError = (cause: unknown): ConnectionAttemptError => {
    if (!(cause instanceof HubConnectError))
      return new ConnectionTransientError({
        reason: "remote-unavailable",
        detail: "The key of this phone could not be read. Restart the app.",
      });
    parts.onState(HUB_STATE[cause.failure] ?? "ok");
    return hubConnectionError(cause.failure);
  };
  return {
    prepare: Effect.fn("HubGateway.prepare")((address: HubAddress) =>
      Effect.tryPromise({ try: () => connect(address), catch: attemptError }).pipe(
        Effect.tap(() => Effect.sync(() => parts.onState("ok"))),
      ),
    ),
    disconnect: Effect.fn("HubGateway.disconnect")((address: HubAddress) =>
      Effect.sync(() => {
        parts.bridge.close(address.route);
        parts.transport.disconnect(address.route);
      }),
    ),
  };
}
