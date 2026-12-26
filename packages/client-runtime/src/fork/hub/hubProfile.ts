import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ForkHubAddress, parseHubPairLink } from "@t3tools/contracts/forkHub";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import type {
  BearerConnectionProfile,
  ConnectionCredential,
  ConnectionRoute,
} from "../../connection/catalog.ts";
import {
  type ConnectionAttemptError,
  ConnectionBlockedError,
  ConnectionTransientError,
} from "../../connection/model.ts";
import { type HubEndpoint, HubGateway, type HubTransport } from "./gateway.ts";
import { hubOrigin } from "./hubHttp.ts";

type HubLink = ForkHubAddress & { readonly token: string };

const blocked = (detail: string) => new ConnectionBlockedError({ reason: "configuration", detail });

export const HUB_ROUTE_LABEL = "Hub";

/** The hub address of a saved route, or undefined for each other kind of route. */
export function hubOf(route: Pick<ConnectionRoute, "profile">): ForkHubAddress | undefined {
  const profile = Option.getOrNull(route.profile);
  return profile?._tag === "BearerConnectionProfile" ? profile.hub : undefined;
}

const addressOf = ({ hubUrl, route, peerId }: ForkHubAddress): ForkHubAddress => ({
  hubUrl,
  route,
  peerId,
});

/** Gives null for a link of another kind. The error does not repeat the link. */
export const readHubLink = (pairingUrl: string | undefined) =>
  Effect.try({
    try: () => (pairingUrl === undefined ? null : parseHubPairLink(pairingUrl)),
    catch: () => blocked("This QR code is not valid. Select Add phone on the PC, then scan again."),
  });

/** The saved id has no route in it, because the runtime writes ids into errors and logs. */
export const hubConnectionId = (environmentId: EnvironmentId) => `hub:${environmentId}`;

/** The saved addresses are always the virtual ones, also when the gateway gives another one. */
export const hubProfileFields = (hub: ForkHubAddress) => ({
  httpBaseUrl: hubOrigin(hub.route),
  wsBaseUrl: hubOrigin(hub.route).replace(/^http/, "ws"),
  hub: addressOf(hub),
});

export const openHubTarget = Effect.fnUntraced(function* (link: HubLink) {
  const gateway = yield* HubGateway;
  return { ...(yield* gateway.prepare(addressOf(link))), credential: link.token };
});

export const phoneKeyMissing = () =>
  blocked("This phone cannot sign its requests. Restart the app, then scan the QR code again.");

export const hubAddressIsFixed = () =>
  blocked("To change this address, scan the QR code of the PC again.");

const holders = new WeakMap<HubTransport, Map<string, number>>();

/** Two sessions of one PC can overlap, so only the last one that ends closes the channel. */
const holdHub = (
  gateway: HubTransport,
  hub: ForkHubAddress,
): Effect.Effect<void, never, Scope.Scope> => {
  const counts = holders.get(gateway) ?? new Map<string, number>();
  holders.set(gateway, counts);
  return Effect.acquireRelease(
    Effect.sync(() => void counts.set(hub.route, (counts.get(hub.route) ?? 0) + 1)),
    () =>
      Effect.suspend(() => {
        const left = (counts.get(hub.route) ?? 1) - 1;
        if (left > 0) counts.set(hub.route, left);
        else counts.delete(hub.route);
        return left > 0 ? Effect.void : gateway.disconnect(addressOf(hub));
      }),
  );
};

/** Closes the encrypted channel of a hub route when the scope of the attempt closes. */
export const makeHubAttempt = Effect.map(
  HubGateway,
  (gateway) => (route: ConnectionRoute) =>
    Effect.suspend(() => {
      const hub = hubOf(route);
      return hub ? holdHub(gateway, hub) : Effect.void;
    }),
);

const isAttemptError = Schema.is(Schema.Union([ConnectionBlockedError, ConnectionTransientError]));

const pairingFailed = <E>(error: E | ConnectionAttemptError) =>
  isAttemptError(error) && error.hop === "server" && error.failureCause !== "clock_skew"
    ? blocked("The pairing did not work. Select Add phone on the PC, then scan the new code.")
    : error;

/** Runs a pairing with the gateway. After a hub link fails, the code can be used up. */
export const withHubPairing =
  (gateway: HubTransport) =>
  <A, E, R>(pairing: Effect.Effect<A, E, R>, input: { readonly pairingUrl?: string }) =>
    readHubLink(input.pairingUrl).pipe(
      Effect.flatMap((link) =>
        link
          ? holdHub(gateway, link).pipe(
              Effect.andThen(pairing),
              Effect.mapError(pairingFailed<E>),
              Effect.scoped,
            )
          : pairing,
      ),
      Effect.provideService(HubGateway, gateway),
    );

/** Gives the address in use. A hub accepts only a session that is bound to the key of the phone. */
export const makeHubEndpoint = Effect.map(
  HubGateway,
  (gateway) =>
    (
      profile: BearerConnectionProfile,
      credential: ConnectionCredential,
    ): Effect.Effect<HubEndpoint, ConnectionAttemptError> => {
      if (profile.hub === undefined) return Effect.succeed(profile);
      return credential._tag === "DpopConnectionCredential"
        ? gateway.prepare(profile.hub)
        : Effect.fail(phoneKeyMissing());
    },
);
