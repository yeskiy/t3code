import type { ForkHubAddress } from "@t3tools/contracts/forkHub";
import { buildHubPairLink } from "@t3tools/contracts/forkHub";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Tracer from "effect/Tracer";
import * as NodeUtil from "node:util";

import * as Story from "../../../testkit/story/Story.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  ConnectionProfile,
  type ConnectionCatalogEntry,
} from "../../connection/catalog.ts";
import * as ConnectionDriver from "../../connection/driver.ts";
import { BearerConnectionTarget, type ConnectionAttemptError } from "../../connection/model.ts";
import {
  canEditRouteAddress,
  connectionRouteAddress,
  connectionRouteLabelText,
  connectionRoutes,
} from "../../connection/routes.ts";
import * as RpcSession from "../../rpc/session.ts";
import { hubConnectionError, HubGateway, type HubFailure } from "./gateway.ts";

const ROUTE = "0123456789abcdef".repeat(2);
const CODE = "one-time-code-1";
const address: ForkHubAddress = {
  hubUrl: "https://hub.example.test",
  route: ROUTE,
  peerId: "12D3KooW" + "A".repeat(44),
};
const LINK = buildHubPairLink(address, CODE);
const ORIGIN = `https://${ROUTE}.t3-hub.invalid`;
const SOCKET_ORIGIN = ORIGIN.replace("https", "wss");
const TAILNET = "https://studio-pc.tailnet.example.test";
const LAN = "http://192.168.1.5:3773";

const definePc = (httpBaseUrl = ORIGIN) =>
  Story.Host.define("env-hub-pc", {
    label: "Studio PC",
    httpBaseUrl,
    aliasOrigins: [ORIGIN, LAN, TAILNET, "http://127.0.0.1:4100"].filter(
      (origin) => origin !== httpBaseUrl,
    ),
    dpopEnabled: true,
    capabilities: {
      repositoryIdentity: true,
      connectionProbe: true,
      accessTokenRenewal: true,
      sessionKeyPairing: true,
    },
  });

const fakeGateway = (endpoint = ORIGIN) => {
  const calls: Array<string> = [];
  const next: { failure: HubFailure | null; hold: Effect.Effect<void> } = {
    failure: null,
    hold: Effect.void,
  };
  const layer = Layer.succeed(HubGateway, {
    prepare: (hub) =>
      Effect.suspend(() => {
        calls.push(`prepare ${hub.route} ${hub.peerId}`);
        return next.failure
          ? Effect.fail(hubConnectionError(next.failure))
          : Effect.as(next.hold, {
              httpBaseUrl: endpoint,
              wsBaseUrl: endpoint.replace(/^http/, "ws"),
            });
      }),
    disconnect: (hub) => Effect.sync(() => void calls.push(`disconnect ${hub.route}`)),
  });
  const count = (call: "prepare" | "disconnect") =>
    calls.filter((entry) => entry.startsWith(call)).length;
  return { layer, calls, next, count };
};

const PC = definePc();
const pairThroughHub = [
  Story.Client.pair(PC, { pairingUrl: LINK }),
  Story.Client.awaitConnected(PC, { minGeneration: 1 }),
] as const;

const entryOf = Effect.fnUntraced(function* (state: Parameters<StoryRun>[0]) {
  const entry = (yield* SubscriptionRef.get(state.registry().entries)).get(PC.environmentId);
  if (entry === undefined) throw new Error("The PC is not saved.");
  return entry;
});
type StoryRun = Parameters<typeof Story.do>[1];

/** A second driver on the runtime of the story, for a session beside the live one. */
const makeDriver = (state: Parameters<StoryRun>[0]) =>
  Effect.provide(
    ConnectionDriver.make,
    RpcSession.layer({}).pipe(Layer.provideMerge(state.runtimeLayer())),
  );

const profileOf = (entry: ConnectionCatalogEntry) => {
  const profile = Option.getOrThrow(entry.profile);
  if (profile._tag !== "BearerConnectionProfile") throw new Error("Not a bearer profile.");
  return profile;
};

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  const reason = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
  if (reason?._tag !== "Fail") throw new Error("Expected a failure.");
  return reason.error;
};

const tokenRequests = (state: Parameters<StoryRun>[0]) =>
  state.host(PC).httpRequests.filter(({ pathname }) => pathname === "/oauth/token");

describe("a PC behind a hub", () => {
  it.effect("pairs with a signed request, saves the virtual address, and connects", () => {
    const hub = fakeGateway();
    return Story.make({
      name: "hub-pair",
      hosts: [PC],
      extraLayer: hub.layer,
      connection: { directWebSocketHeaders: "dpop" },
    })(
      ...pairThroughHub,
      Story.do("check the saved route", (state) =>
        Effect.gen(function* () {
          const entry = yield* entryOf(state);
          expect(profileOf(entry)).toMatchObject({
            connectionId: "hub:env-hub-pc",
            httpBaseUrl: ORIGIN,
            wsBaseUrl: ORIGIN.replace("https", "wss"),
            hub: address,
          });
          const [route] = connectionRoutes(entry);
          expect(connectionRouteLabelText(route!)).toBe("Hub");
          expect(connectionRouteAddress(route!)).toBeNull();
          expect(canEditRouteAddress(entry, "hub:env-hub-pc")).toBe(false);
          const [request] = tokenRequests(state);
          expect(request?.headers.dpop).toBeTruthy();
          expect(new URLSearchParams(request?.body ?? "").get("subject_token")).toBe(CODE);
          expect(state.host(PC).httpRequests.every(({ url }) => url.startsWith(ORIGIN))).toBe(true);
          expect(state.host(PC).sockets.every(({ url }) => url.startsWith(SOCKET_ORIGIN))).toBe(
            true,
          );
          expect(state.host(PC).sockets.every(({ headers }) => headers === undefined)).toBe(true);
          expect((yield* state.currentPrepared(PC.environmentId))?.httpBaseUrl).toBe(ORIGIN);
        }),
      ),
    );
  });

  it.effect("uses another prepared address without saving it", () => {
    const hub = fakeGateway("http://127.0.0.1:4100");
    return Story.make({ name: "hub-local-endpoint", hosts: [PC], extraLayer: hub.layer })(
      ...pairThroughHub,
      Story.do("check the addresses", (state) =>
        Effect.gen(function* () {
          expect((yield* state.currentPrepared(PC.environmentId))?.httpBaseUrl).toBe(
            "http://127.0.0.1:4100",
          );
          expect(profileOf(yield* entryOf(state)).httpBaseUrl).toBe(ORIGIN);
        }),
      ),
    );
  });

  it.effect("ignores each other address that the PC reports", () => {
    const hub = fakeGateway();
    return Story.make({ name: "hub-learned-routes", hosts: [PC], extraLayer: hub.layer })(
      ...pairThroughHub,
      Story.do("the PC reports a network address", (state) => {
        const host = state.host(PC);
        host.serverConfig = {
          ...host.serverConfig,
          directEndpoints: [
            { httpBaseUrl: LAN, kind: "lan" },
            { httpBaseUrl: TAILNET, kind: "tailnet" },
          ],
        };
      }),
      Story.Client.reconnect(PC),
      Story.settle(20),
      Story.do("check the routes", (state) =>
        Effect.gen(function* () {
          expect(connectionRoutes(yield* entryOf(state))).toHaveLength(1);
          expect(state.host(PC).httpRequests.every(({ url }) => url.startsWith(ORIGIN))).toBe(true);
        }),
      ),
    );
  });

  it.effect("never uses an address that the PC reported before it had a hub", () => {
    const hub = fakeGateway();
    const connectionId = `learned:${PC.environmentId}:${LAN}@hub:${PC.environmentId}`;
    return Story.make({ name: "hub-old-learned-route", hosts: [PC], extraLayer: hub.layer })(
      ...pairThroughHub,
      Story.do("dial a saved learned route", (state) =>
        Effect.gen(function* () {
          const entry = yield* entryOf(state);
          const driver = yield* makeDriver(state);
          const learned = {
            target: new BearerConnectionTarget({
              environmentId: PC.environmentId,
              label: "Studio PC",
              connectionId,
            }),
            profile: Option.some(
              new BearerConnectionProfile({
                connectionId,
                environmentId: PC.environmentId,
                label: "Studio PC",
                httpBaseUrl: `${LAN}/`,
                wsBaseUrl: "ws://192.168.1.5:3773/",
                learned: true,
                network: "tailscale",
              }),
            ),
          };
          const lease = yield* driver
            .connect(
              { ...entry, ...learned, alternateRoutes: connectionRoutes(entry) },
              () => Effect.void,
            )
            .pipe(Effect.scoped);
          expect(lease.prepared.httpBaseUrl).toBe(ORIGIN);
          expect(state.host(PC).httpRequests.some(({ url }) => url.startsWith(LAN))).toBe(false);
        }),
      ),
    );
  });

  it.effect("closes the channel once at the end of each session", () => {
    const hub = fakeGateway();
    return Story.make({ name: "hub-channel-end", hosts: [PC], extraLayer: hub.layer })(
      ...pairThroughHub,
      Story.do("forget the pairing calls", () => void hub.calls.splice(0)),
      Story.Client.reconnect(PC),
      Story.do("one session ended", () => {
        expect(hub.count("disconnect")).toBe(1);
        expect(hub.calls[0]).toBe(`disconnect ${ROUTE}`);
      }),
      Story.Client.remove(PC),
      Story.do("the second session ended", () => expect(hub.count("disconnect")).toBe(2)),
    );
  });

  it.effect("keeps the channel while a second session uses it", () => {
    const hub = fakeGateway();
    return Story.make({ name: "hub-channel-shared", hosts: [PC], extraLayer: hub.layer })(
      ...pairThroughHub,
      Story.do("open and close a session beside the live one", (state) =>
        Effect.gen(function* () {
          const driver = yield* makeDriver(state);
          const before = hub.count("disconnect");
          yield* driver.connect(yield* entryOf(state), () => Effect.void).pipe(Effect.scoped);
          expect(hub.count("disconnect")).toBe(before);
        }),
      ),
      Story.Client.remove(PC),
      Story.do("the last session closes it", () =>
        expect(hub.calls.at(-1)).toBe(`disconnect ${ROUTE}`),
      ),
    );
  });

  it.effect("closes the channel when an attempt is interrupted", () => {
    const hub = fakeGateway();
    return Story.make({ name: "hub-interrupt", hosts: [PC], extraLayer: hub.layer })(
      Story.do("interrupt a pairing in the gateway", (state) =>
        Effect.gen(function* () {
          const reached = yield* Deferred.make<void>();
          hub.next.hold = Effect.andThen(Deferred.succeed(reached, undefined), Effect.never);
          const pairing = yield* Effect.forkChild(
            state.onboarding().registerPairing({ pairingUrl: LINK }),
          );
          yield* Deferred.await(reached);
          yield* Fiber.interrupt(pairing);
          hub.next.hold = Effect.void;
          expect(hub.count("disconnect")).toBe(1);
          expect(tokenRequests(state)).toHaveLength(0);
        }),
      ),
      ...pairThroughHub,
      Story.do("the PC closes the socket", (state) => dropSockets(state)),
      Story.Client.awaitPhase(PC, "backoff"),
      Story.do("interrupt a session in the gateway", (state) =>
        Effect.gen(function* () {
          const reached = yield* Deferred.make<void>();
          hub.next.hold = Effect.andThen(Deferred.succeed(reached, undefined), Effect.never);
          yield* state.registry().retryNow(PC.environmentId);
          yield* Deferred.await(reached);
          hub.calls.splice(0);
          yield* state.registry().remove(PC.environmentId);
          expect(hub.calls).toEqual([`disconnect ${ROUTE}`]);
        }),
      ),
    );
  });

  it.effect("sends the one-time code once, and closes the channel after a failure", () => {
    const hub = fakeGateway();
    return Story.make({ name: "hub-pair-failure", hosts: [PC], extraLayer: hub.layer })(
      Story.Host.configure(PC, "cancels the token request", (host) =>
        host.setTokenExchangeBehavior({ networkError: true }),
      ),
      Story.do("pair", (state) =>
        Effect.gen(function* () {
          const error = failureOf(
            yield* Effect.exit(state.onboarding().registerPairing({ pairingUrl: LINK })),
          );
          expect(error).toMatchObject({
            _tag: "ConnectionBlockedError",
            message:
              "The pairing did not work. Select Add phone on the PC, then scan the new code.",
          });
          expect(tokenRequests(state)).toHaveLength(1);
          expect(hub.count("disconnect")).toBe(1);
          expect((yield* SubscriptionRef.get(state.registry().entries)).size).toBe(0);
        }),
      ),
    );
  });

  it.effect("does not spend the code when the phone cannot sign", () => {
    const hub = fakeGateway();
    const old = Story.Host.define("env-hub-pc", {
      label: "Old PC",
      httpBaseUrl: ORIGIN,
      capabilities: { repositoryIdentity: true },
    });
    return Story.make({ name: "hub-no-signature", hosts: [old], extraLayer: hub.layer })(
      Story.do("pair", (state) =>
        Effect.gen(function* () {
          const error = failureOf(
            yield* Effect.exit(state.onboarding().registerPairing({ pairingUrl: LINK })),
          );
          expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });
          expect(tokenRequests(state)).toHaveLength(0);
        }),
      ),
    );
  });

  it.effect("refuses a session without a phone key", () => {
    const hub = fakeGateway();
    const connectionId = "hub:env-hub-pc";
    return Story.make({ name: "hub-bearer", hosts: [PC], extraLayer: hub.layer })(
      Story.Client.register(
        "a hub route with a plain token",
        new BearerConnectionRegistration({
          target: new BearerConnectionTarget({
            environmentId: PC.environmentId,
            label: "Studio PC",
            connectionId,
          }),
          profile: new BearerConnectionProfile({
            connectionId,
            environmentId: PC.environmentId,
            label: "Studio PC",
            httpBaseUrl: ORIGIN,
            wsBaseUrl: ORIGIN.replace("https", "wss"),
            hub: address,
          }),
          credential: new BearerConnectionCredential({ token: "plain-token" }),
        }),
      ),
      Story.Client.awaitPhase(PC, "blocked"),
      Story.do("nothing was sent", (state) => {
        expect(hub.count("prepare")).toBe(0);
        expect(state.host(PC).httpRequests).toHaveLength(0);
      }),
    );
  });

  it.effect("refuses a new address, and accepts a new hub link of the same PC", () => {
    const hub = fakeGateway();
    const otherRoute = "fedcba9876543210".repeat(2);
    const moved = { ...address, hubUrl: "https://hub-two.example.test", route: otherRoute };
    const stranger = { ...moved, peerId: "12D3KooW" + "B".repeat(44) };
    const pc = Story.Host.define("env-hub-pc", {
      ...PC.options,
      aliasOrigins: [`https://${otherRoute}.t3-hub.invalid`],
    });
    return Story.make({ name: "hub-address-change", hosts: [pc], extraLayer: hub.layer })(
      Story.Client.pair(pc, { pairingUrl: LINK }),
      Story.Client.awaitConnected(pc),
      Story.do("change the address by hand", (state) =>
        Effect.gen(function* () {
          const update = state
            .onboarding()
            .updateBearer({ environmentId: pc.environmentId, httpBaseUrl: LAN });
          expect(failureOf(yield* Effect.exit(update))).toMatchObject({
            message: "To change this address, scan the QR code of the PC again.",
          });
        }),
      ),
      Story.do("scan a code with another key", (state) =>
        Effect.gen(function* () {
          const pairingUrl = buildHubPairLink(stranger, "code-2");
          const sent = tokenRequests(state).length;
          const exit = yield* Effect.exit(state.onboarding().registerPairing({ pairingUrl }));
          expect(failureOf(exit)).toMatchObject({ _tag: "ConnectionBlockedError" });
          expect(tokenRequests(state)).toHaveLength(sent);
        }),
      ),
      Story.Client.pair(pc, { pairingUrl: buildHubPairLink(moved, "code-3") }),
      Story.do("the new hub replaces the old one", (state) =>
        Effect.gen(function* () {
          const routes = connectionRoutes(yield* entryOf(state));
          expect(routes).toHaveLength(1);
          expect(profileOf(yield* entryOf(state)).hub).toEqual(moved);
        }),
      ),
    );
  });

  it.effect("asks for a new QR code when the PC does not know the phone", () => {
    const hub = fakeGateway();
    return Story.make({ name: "hub-phone-unknown", hosts: [PC], extraLayer: hub.layer })(
      ...pairThroughHub,
      Story.Host.configure(PC, "forgets the phone", (host) =>
        host.setHttpPatternHandler(
          "gate",
          () => true,
          () => Effect.succeed(Response.json({ code: "hub_phone_unknown" }, { status: 403 })),
        ),
      ),
      Story.do("the PC closes the socket", (state) => dropSockets(state)),
      Story.Client.awaitPhase(PC, "backoff"),
      Story.Client.retryNow(PC),
      Story.Client.awaitPhase(PC, "blocked", (state) => {
        expect(state.lastFailure?.message).toBe(
          "This PC does not know this phone. Select Add phone on the PC, then scan the new code.",
        );
        return true;
      }),
    );
  });

  it.effect("blocks a saved hub entry in an app without a gateway, and keeps it", () => {
    const hub = fakeGateway();
    const storage = Story.do("the entry stays", (state) =>
      Effect.gen(function* () {
        expect(profileOf(yield* entryOf(state)).hub).toEqual(address);
      }),
    );
    return Story.make({
      name: "hub-no-gateway",
      hosts: [PC],
      extraLayer: Layer.unwrap(
        Effect.sync(() =>
          hub.calls.length === 0
            ? hub.layer
            : Layer.succeed(HubGateway, Context.get(Context.empty(), HubGateway)),
        ),
      ),
    })(
      ...pairThroughHub,
      Story.Client.restart(),
      Story.Client.awaitPhase(PC, "blocked", (state) => {
        expect(state.lastFailure?.message).toBe("This app cannot connect through a hub.");
        return true;
      }),
      storage,
    );
  });

  it.effect("keeps the route, the code, and the token out of errors, logs, and traces", () => {
    const hub = fakeGateway();
    const seen: Array<string> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const { attribute, end } = span;
        span.attribute = (key, value) => {
          seen.push(`${key}=${String(value)}`);
          attribute.call(span, key, value);
        };
        span.end = (time, exit) => {
          // A trace exporter reads only the failure of a span, never its result.
          seen.push(options.name, Exit.isFailure(exit) ? inspect(exit.cause) : "");
          end.call(span, time, exit);
        };
        return span;
      },
    });
    const logger = Logger.make(({ message, cause }) => void seen.push(inspect({ message, cause })));
    return Story.make({
      name: "hub-no-secret",
      hosts: [PC],
      extraLayer: Layer.mergeAll(
        hub.layer,
        Layer.succeed(Tracer.Tracer, tracer),
        Logger.layer([logger]),
      ),
    })(
      Story.Host.configure(PC, "cancels the token request", (host) =>
        host.setTokenExchangeBehavior({ networkError: true, once: true }),
      ),
      Story.do("a failed pairing", (state) =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(state.onboarding().registerPairing({ pairingUrl: LINK }));
          seen.push(inspect(exit));
        }),
      ),
      Story.do("a broken link", (state) =>
        Effect.gen(function* () {
          const pairingUrl = LINK.replace("v=1", "v=2");
          const exit = yield* Effect.exit(state.onboarding().registerPairing({ pairingUrl }));
          expect(failureOf(exit)).toMatchObject({ _tag: "ConnectionBlockedError" });
          seen.push(inspect(exit));
        }),
      ),
      ...pairThroughHub,
      ...([500, 404] as const).flatMap((status) => [
        Story.Host.configure(PC, `answers ${status}`, (host) =>
          host.setHttpPatternHandler(
            "fault",
            () => true,
            () => Effect.succeed(new Response("no", { status })),
          ),
        ),
        Story.do("the session ends", (state) => dropSockets(state)),
        Story.Client.awaitPhase(PC, "backoff"),
        Story.Client.retryNow(PC),
        Story.Client.awaitPhase(PC, "backoff", (state) => {
          seen.push(inspect(state.lastFailure));
          return state.lastFailure?.reason === "remote-unavailable";
        }),
        Story.Host.configure(PC, "recovers", (host) =>
          host.setHttpPatternHandler("fault", () => true, undefined),
        ),
        Story.Client.retryNow(PC),
        Story.Client.awaitConnected(PC),
      ]),
      Story.do("search the output", () => {
        const text = seen.join("\n");
        expect(text).toContain("clientRuntime.environment.fetchRemoteEnvironmentDescriptor");
        for (const secret of [ROUTE, CODE, "access-1-env-hub-pc", "ws-ticket-"])
          expect(text.split("\n").filter((line) => line.includes(secret))).toEqual([]);
      }),
    );
  });
});

const inspect = (value: unknown) => NodeUtil.inspect(value, { depth: 20 });

const dropSockets = (state: Parameters<StoryRun>[0]) =>
  Effect.sync(() => state.host(PC).dropSockets({ code: 1012 }));

describe("saved profiles", () => {
  const decode = Schema.decodeUnknownSync(ConnectionProfile);
  const old = {
    _tag: "BearerConnectionProfile",
    connectionId: "bearer:env:https://studio.example.test",
    environmentId: "env",
    label: "Studio",
    httpBaseUrl: "https://studio.example.test/",
    wsBaseUrl: "wss://studio.example.test/",
  };

  it("reads a profile without a hub and a profile with a hub", () => {
    expect(decode(old)).not.toHaveProperty("hub");
    expect(decode({ ...old, hub: address })).toMatchObject({ hub: address });
  });
});

describe("hubConnectionError", () => {
  const error = (failure: HubFailure): ConnectionAttemptError => hubConnectionError(failure);

  it("repeats an attempt only when the user need not act", () => {
    const failures = [
      "sign-in",
      "refused",
      "protocol",
      "wrong-pc",
      "pc-offline",
      "busy",
      "unreachable",
    ] as const;
    expect(
      failures.filter((failure) => error(failure)._tag === "ConnectionTransientError"),
    ).toEqual(["pc-offline", "busy", "unreachable"]);
  });
});
