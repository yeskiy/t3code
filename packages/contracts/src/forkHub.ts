import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RelayAgentAwarenessPreferences } from "./relay.ts";

export const FORK_HUB_WS_METHODS = {
  status: "fork.hub.status",
  update: "fork.hub.update",
  forget: "fork.hub.forget",
  pair: "fork.hub.pair",
  pushRegister: "fork.hub.push.register",
  pushUnregister: "fork.hub.push.unregister",
} as const;

const pattern = (value: RegExp) => Schema.String.check(Schema.isPattern(value));

const ForkHubRoute = pattern(/^[a-f0-9]{32}$/);
const ForkHubPeerId = pattern(/^[A-Za-z0-9]{20,128}$/);
/** The secret of one PC. It names the route of that PC. */
export const FORK_HUB_SECRET_PATTERN = /^t3pc_([a-f0-9]{32})_[a-f0-9]{64}$/;
const ShortId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

export const ForkHubAddress = Schema.Struct({
  hubUrl: Schema.String,
  route: ForkHubRoute,
  peerId: ForkHubPeerId,
});
export type ForkHubAddress = typeof ForkHubAddress.Type;

export const ForkHubStatus = Schema.Struct({
  hubUrl: Schema.String,
  enabled: Schema.Boolean,
  hasSecret: Schema.Boolean,
  phase: Schema.Literals(["off", "connecting", "connected", "waiting", "error"]),
  problem: Schema.NullOr(
    Schema.Literals(["refused", "unreachable", "policy", "storage", "no-listener"]),
  ),
});
export type ForkHubStatus = typeof ForkHubStatus.Type;

export const ForkHubUpdateInput = Schema.Struct({
  hubUrl: Schema.String.check(Schema.isMaxLength(2048)),
  enabled: Schema.Boolean,
  /** Only an input holds the secret. Without it, the saved secret stays. */
  secret: Schema.optionalKey(Schema.RedactedFromValue(pattern(FORK_HUB_SECRET_PATTERN))),
});
export type ForkHubUpdateInput = typeof ForkHubUpdateInput.Type;

export const ForkHubPairResult = Schema.Struct({
  /** The link for the QR code. It holds a one-time code. */
  url: Schema.String,
  id: Schema.String,
  expiresAt: Schema.DateTimeUtc,
});
export type ForkHubPairResult = typeof ForkHubPairResult.Type;

export const ForkHubPushRegisterInput = Schema.Struct({
  deviceId: ShortId,
  userId: ShortId,
  token: Schema.RedactedFromValue(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  package: pattern(/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/).check(Schema.isMaxLength(255)),
  /** An uncompressed P-256 point (65 bytes) as base64url. */
  publicKey: pattern(/^[\w-]{87}$/),
  /** 16 bytes as base64url. */
  authSecret: Schema.RedactedFromValue(pattern(/^[\w-]{22}$/)),
  appVersion: Schema.optionalKey(ShortId),
  preferences: RelayAgentAwarenessPreferences,
});
export type ForkHubPushRegisterInput = typeof ForkHubPushRegisterInput.Type;

export class ForkHubError extends Schema.TaggedError<ForkHubError>()("ForkHubError", {
  reason: Schema.Literals([
    "address",
    "secret",
    "storage",
    "not-connected",
    "policy",
    "permissions",
    "registration",
  ]),
}) {
  override get message(): string {
    return `The hub request failed: ${this.reason}.`;
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const isHubOrigin = (value: string) => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return (
    url !== null &&
    url.origin === value &&
    (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)))
  );
};

export function buildHubPairLink(address: ForkHubAddress, token: string, scheme = "t3fork") {
  return `${scheme}://hub-pair#${new URLSearchParams({
    v: "1",
    hub: address.hubUrl,
    route: address.route,
    peer: address.peerId,
    token,
  })}`;
}

// The build of the app picks the scheme, and Hermes and Node read custom schemes differently.
const HUB_PAIR_LINK = /^[a-z][a-z\d+.-]*:\/\/hub-pair(?=$|[/?#])[^#]*(?:#(.*))?$/i;
const isAddress = Schema.is(ForkHubAddress);

/** Gives null for another kind of link, and throws `ForkHubError` for a broken hub link. */
export function parseHubPairLink(
  value: string,
): (ForkHubAddress & { readonly token: string }) | null {
  const link = HUB_PAIR_LINK.exec(value.trim());
  if (!link) return null;
  const fields = new URLSearchParams(link[1]);
  const read = (name: string) => fields.get(name) ?? "";
  const address = { hubUrl: read("hub"), route: read("route"), peerId: read("peer") };
  const token = read("token");
  if (read("v") !== "1" || !token || !isHubOrigin(address.hubUrl) || !isAddress(address))
    throw new ForkHubError({ reason: "address" });
  return { ...address, token };
}

const NoInput = Schema.Struct({});
const error = Schema.Union([ForkHubError, EnvironmentAuthorizationError]);

export const WsForkHubStatusRpc = Rpc.make(FORK_HUB_WS_METHODS.status, {
  payload: NoInput,
  success: ForkHubStatus,
  error,
  stream: true,
});
export const WsForkHubUpdateRpc = Rpc.make(FORK_HUB_WS_METHODS.update, {
  payload: ForkHubUpdateInput,
  success: ForkHubStatus,
  error,
});
export const WsForkHubForgetRpc = Rpc.make(FORK_HUB_WS_METHODS.forget, {
  payload: NoInput,
  success: ForkHubStatus,
  error,
});
export const WsForkHubPairRpc = Rpc.make(FORK_HUB_WS_METHODS.pair, {
  payload: NoInput,
  success: ForkHubPairResult,
  error,
});
export const WsForkHubPushRegisterRpc = Rpc.make(FORK_HUB_WS_METHODS.pushRegister, {
  payload: ForkHubPushRegisterInput,
  error,
});
export const WsForkHubPushUnregisterRpc = Rpc.make(FORK_HUB_WS_METHODS.pushUnregister, {
  payload: NoInput,
  error,
});
