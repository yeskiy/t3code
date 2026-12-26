// Adapted from njzydark/t3code (MIT). See packages/fork-hub-transport/NOTICE.md.
import {
  AuthAccessWriteScope,
  AuthRelayWriteScope,
  AuthStandardClientScopes,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  buildHubPairLink,
  FORK_HUB_SECRET_PATTERN,
  ForkHubError,
  type ForkHubPairResult,
  type ForkHubStatus,
  type ForkHubUpdateInput,
} from "@t3tools/contracts/forkHub";
import type { connectHost, HubHostInput, HubStreamRequest } from "@t3tools/fork-hub-transport/node";
import { type HubFailure, validateHubAddress } from "@t3tools/fork-hub-transport/protocol";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpServer from "effect/http/HttpServer";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../../auth/PairingGrantStore.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { allowsRemoteClients } from "../../policy/managedLimits.ts";
import { ServerActivation, withoutParentSpan } from "../../serverActivation.ts";
import { loopbackUrlHostForAddress } from "../../startupAccess.ts";
import {
  decideAccess,
  dpopThumbprint,
  isTokenRequest,
  keepPairedPhones,
  type PairedPhone,
} from "./hubAccess.ts";
import { type HubConfig, type HubIdentity, makeHubStore } from "./hubConfig.ts";

/** A stolen phone may not add other devices or change the hub. */
const NOT_FOR_PHONES: ReadonlySet<AuthEnvironmentScope> = new Set([
  AuthAccessWriteScope,
  AuthRelayWriteScope,
]);
const PAIRING_TTL = Duration.minutes(10);
const MINUTE = 60_000;
const LONGEST_WAIT = MINUTE;
const REFUSED_WAIT = 5 * MINUTE;
/** An old connection of this PC can hold the route for a moment, so the first refusals retry soon. */
const EARLY_REFUSALS = 3;

const OFF: ForkHubStatus = {
  hubUrl: "",
  enabled: false,
  hasSecret: false,
  phase: "off",
  problem: null,
};

/** The state of the gate when it let a token request through. */
interface Admission {
  readonly at: number;
  readonly paired: boolean;
  readonly links: ReadonlyArray<string>;
}

export class ForkHub extends Context.Service<
  ForkHub,
  {
    readonly status: Stream.Stream<ForkHubStatus>;
    readonly update: (input: ForkHubUpdateInput) => Effect.Effect<ForkHubStatus, ForkHubError>;
    readonly forget: Effect.Effect<ForkHubStatus, ForkHubError>;
    /** Gives a one-time link that carries the rights of the caller, without device management. */
    readonly pair: (session: {
      readonly sessionId: AuthSessionId;
      readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    }) => Effect.Effect<ForkHubPairResult, ForkHubError>;
    /** The hub that this server uses to send alerts, or null when the hub is off. */
    readonly uplink: Effect.Effect<{
      readonly hubUrl: string;
      readonly secret: Redacted.Redacted;
    } | null>;
  }
>()("t3/fork/hub/ForkHub") {}

const routeOf = (secret: string) => FORK_HUB_SECRET_PATTERN.exec(secret)?.[1];

const make = Effect.gen(function* () {
  const store = makeHubStore(yield* ServerSecretStore.ServerSecretStore);
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore.SessionStore;
  const grants = yield* PairingGrantStore.PairingGrantStore;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const server = yield* HttpServer.HttpServer;
  const clock = yield* Clock.Clock;
  const scope = yield* Scope.Scope;
  const activation = (yield* ServerActivation) ?? Effect.void;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const lock = yield* Semaphore.make(1);
  const phonesLock = yield* Semaphore.make(1);
  const status = yield* SubscriptionRef.make(OFF);
  const checkPhones = yield* Queue.sliding<void>(1);
  /** The open links of `pair`, with the time when each one expires. */
  const links = new Map<string, number>();
  const admissions = new WeakMap<HubStreamRequest, Admission>();
  const live: {
    saved: HubConfig | undefined;
    connector: Fiber.Fiber<void> | undefined;
    identity: HubIdentity | undefined;
    phones: ReadonlyArray<PairedPhone>;
    closePhone: (phone: string) => void;
  } = {
    saved: undefined,
    connector: undefined,
    identity: undefined,
    phones: [],
    closePhone: () => {},
  };

  const report = (phase: ForkHubStatus["phase"], problem: ForkHubStatus["problem"] = null) =>
    SubscriptionRef.update(status, (current) => ({ ...current, phase, problem }));

  const admit = (request: HubStreamRequest) => {
    const at = clock.currentTimeMillisUnsafe();
    const paired = live.phones.some(({ phone }) => phone === request.phone);
    const open = [...links].flatMap(([id, expiresAt]) => (expiresAt > at ? [id] : []));
    const answer = decideAccess({ request, paired, pairingOpen: open.length > 0 });
    if (answer === 200 && isTokenRequest(request))
      admissions.set(request, { at, paired, links: open });
    return answer;
  };

  /** Stores a phone after the server gave it a session. A failure keeps the token from the phone. */
  const recordPhone = Effect.fn("ForkHub.recordPhone")(function* (
    request: HubStreamRequest,
    admission: Admission,
  ) {
    const thumbprint = dpopThumbprint(request.dpop);
    const active = yield* sessions.listActive();
    const session = active.find(
      (entry) =>
        entry.proofKeyThumbprint === thumbprint &&
        // An unknown phone needs a new session. A renewed session of another phone does not count.
        (admission.paired || entry.issuedAt.epochMilliseconds >= admission.at),
    );
    if (thumbprint === null || !session) return yield* new ForkHubError({ reason: "permissions" });
    if (!admission.paired) {
      const unused = new Set((yield* grants.listActive()).map(({ id }) => id));
      if (admission.links.every((id) => unused.has(id)))
        return yield* new ForkHubError({ reason: "permissions" });
    }
    const { phone } = request;
    if (live.phones.some((entry) => entry.phone === phone && entry.thumbprint === thumbprint))
      return;
    const phones = [...live.phones, { phone, thumbprint }];
    yield* store
      .savePhones(phones)
      .pipe(Effect.tapError(() => sessions.revoke(session.sessionId).pipe(Effect.ignore)));
    live.phones = phones;
    yield* Queue.offer(checkPhones, undefined);
  }, phonesLock.withPermit);

  /** Drops each phone without a session. Gives the time when the next session ends. */
  const dropPhones = Effect.fn("ForkHub.dropPhones")(function* () {
    if (live.phones.length === 0) return Infinity;
    const active = new Map(
      (yield* sessions.listActive()).flatMap(({ proofKeyThumbprint, expiresAt }) =>
        proofKeyThumbprint ? [[proofKeyThumbprint, expiresAt.epochMilliseconds] as const] : [],
      ),
    );
    const before = live.phones;
    live.phones = keepPairedPhones(before, new Set(active.keys()));
    if (live.phones.length < before.length) {
      const known = new Set(live.phones.map(({ phone }) => phone));
      before.forEach(({ phone }) => {
        if (!known.has(phone)) live.closePhone(phone);
      });
      yield* store.savePhones(live.phones);
    }
    return Math.min(...live.phones.map(({ thumbprint }) => active.get(thumbprint) ?? Infinity));
  }, phonesLock.withPermit);

  const watchPhones = Effect.gen(function* () {
    const wait = yield* dropPhones().pipe(
      Effect.map((endsAt) => endsAt - clock.currentTimeMillisUnsafe()),
      Effect.catch(() =>
        Effect.logWarning("The list of hub phones is not up to date.").pipe(Effect.as(MINUTE)),
      ),
    );
    // A live socket keeps an expired session in the list for a while.
    yield* Queue.take(checkPhones).pipe(
      Effect.timeoutOption(Duration.millis(Math.min(wait > 0 ? wait : MINUTE, 24 * 60 * MINUTE))),
    );
  }).pipe(Effect.forever);

  const connectOnce = Effect.fnUntraced(function* (
    dial: typeof connectHost,
    input: Pick<HubHostInput, "address" | "secret" | "privateKey" | "target">,
  ) {
    const connected = yield* Deferred.make<number>();
    yield* Deferred.await(connected).pipe(
      Effect.andThen(report("connected")),
      Effect.andThen(Effect.logInfo("This server is connected to the hub.")),
      Effect.forkScoped,
    );
    const failure = yield* Effect.tryPromise({
      try: (signal) =>
        dial({
          ...input,
          signal,
          admit,
          onHttpStatus: (request, code) => {
            const admission = admissions.get(request);
            return admission && code === 200
              ? runPromise(withoutParentSpan(recordPhone(request, admission)))
              : undefined;
          },
          onConnected: (control) => {
            if (signal.aborted) return;
            live.closePhone = control.closePhone;
            Deferred.doneUnsafe(connected, Effect.succeed(clock.currentTimeMillisUnsafe()));
          },
        }),
      catch: (error): HubFailure =>
        Predicate.hasProperty(error, "failure") && error.failure === "refused"
          ? "refused"
          : "unreachable",
    }).pipe(
      Effect.flip,
      Effect.orElseSucceed((): HubFailure => "unreachable"),
    );
    const since = (yield* Deferred.isDone(connected)) ? yield* Deferred.await(connected) : null;
    const lasted = since === null ? 0 : clock.currentTimeMillisUnsafe() - since;
    return { problem: failure === "refused" ? "refused" : "unreachable", lasted } as const;
  }, Effect.scoped);

  const connect = Effect.fnUntraced(function* (config: HubConfig, target: string) {
    const identity = yield* store.identity;
    live.identity = identity;
    yield* store.loadPhones.pipe(
      Effect.tap((phones) => Effect.sync(() => (live.phones = phones))),
      phonesLock.withPermit,
    );
    yield* sessions.streamChanges.pipe(
      Stream.runForEach((change) =>
        change.type === "clientRemoved" ? Queue.offer(checkPhones, undefined) : Effect.void,
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* grants.streamChanges.pipe(
      Stream.runForEach((change) =>
        Effect.sync(() => change.type === "pairingLinkRemoved" && links.delete(change.id)),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* dropPhones().pipe(Effect.ignore);
    yield* Effect.forkScoped(watchPhones);
    // Only a server with a hub loads the libp2p code.
    const transport = yield* Effect.promise(() => import("@t3tools/fork-hub-transport/node"));
    const input = {
      address: {
        hubUrl: config.hubUrl,
        route: routeOf(config.secret) ?? "",
        peerId: identity.peerId,
      },
      secret: config.secret,
      privateKey: identity.privateKey,
      target,
    };
    const tries = { failed: 0, refused: 0 };
    while (true) {
      const { problem, lasted } = yield* connectOnce(transport.connectHost, input);
      if (lasted >= MINUTE) tries.failed = 0;
      tries.refused = problem === "refused" ? tries.refused + 1 : 0;
      if ((yield* SubscriptionRef.get(status)).problem !== problem)
        yield* Effect.logWarning("The hub connection failed. This server tries again.", {
          problem,
        });
      yield* report("waiting", problem);
      const growing = 1000 * 2 ** Math.min(tries.failed, 6) * (0.8 + 0.4 * (yield* Random.next));
      tries.failed += 1;
      yield* Effect.sleep(
        tries.refused > EARLY_REFUSALS ? REFUSED_WAIT : Math.min(growing, LONGEST_WAIT),
      );
    }
  }, Effect.scoped);

  const stop = Effect.suspend(() => {
    const { connector } = live;
    live.connector = undefined;
    live.closePhone = () => {};
    return connector ? Fiber.interrupt(connector) : Effect.void;
  });

  const start = Effect.fnUntraced(function* (config: HubConfig) {
    yield* stop;
    yield* SubscriptionRef.set(status, {
      hubUrl: config.hubUrl,
      enabled: config.enabled,
      hasSecret: true,
      phase: config.enabled ? "connecting" : "off",
      problem: null,
    });
    if (!config.enabled) return;
    if (!allowsRemoteClients(policy)) return yield* report("error", "policy");
    const { address } = server;
    const target =
      "port" in address ? `http://${loopbackUrlHostForAddress(address)}:${address.port}` : "";
    if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+$/.test(target))
      return yield* report("error", "no-listener");
    live.connector = yield* activation.pipe(
      Effect.andThen(connect(config, target)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : // The cause can hold a key, so the log names only the fact.
            Effect.logError("The hub connector stopped. It starts again in one minute.").pipe(
              Effect.andThen(report("error", "storage")),
              Effect.andThen(Effect.sleep(MINUTE)),
            ),
      ),
      Effect.forever,
      withoutParentSpan,
      Effect.forkIn(scope),
    );
  });

  const update = Effect.fn("ForkHub.update")(
    function* (input: ForkHubUpdateInput) {
      if (input.enabled && !allowsRemoteClients(policy))
        return yield* new ForkHubError({ reason: "policy" });
      const { saved } = live;
      const secret = input.secret ? Redacted.value(input.secret) : (saved?.secret ?? "");
      const route = routeOf(secret);
      if (!route) return yield* new ForkHubError({ reason: "secret" });
      const { hubUrl } = yield* Effect.try({
        try: () =>
          validateHubAddress({ hubUrl: input.hubUrl.trim(), route, peerId: "0".repeat(20) }),
        catch: () => new ForkHubError({ reason: "address" }),
      });
      const moved = saved !== undefined && saved.hubUrl !== hubUrl;
      // The saved secret may go only to the hub that it belongs to.
      if (moved && !input.secret) return yield* new ForkHubError({ reason: "secret" });
      const config = { hubUrl, enabled: input.enabled, secret };
      yield* store.saveConfig(config);
      if (moved || saved?.secret !== secret) links.clear();
      live.saved = config;
      yield* start(config);
      return yield* SubscriptionRef.get(status);
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const forget = Effect.gen(function* () {
    yield* store.removeConfig;
    yield* stop;
    live.saved = undefined;
    yield* SubscriptionRef.set(status, OFF);
    return OFF;
  }).pipe(Effect.uninterruptible, lock.withPermit, Effect.withSpan("ForkHub.forget"));

  const pair: ForkHub["Service"]["pair"] = Effect.fn("ForkHub.pair")(function* (session) {
    const { saved, identity } = live;
    const { phase } = yield* SubscriptionRef.get(status);
    const route = saved && routeOf(saved.secret);
    if (!route || !identity || phase !== "connected")
      return yield* new ForkHubError({ reason: "not-connected" });
    const scopes = AuthStandardClientScopes.filter(
      (granted) => session.scopes.includes(granted) && !NOT_FOR_PHONES.has(granted),
    );
    if (scopes.length === 0) return yield* new ForkHubError({ reason: "permissions" });
    const issued = yield* auth
      .createPairingLink({
        callerSessionId: session.sessionId,
        label: "Phone through the hub",
        ttl: PAIRING_TTL,
        scopes,
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new ForkHubError({
              reason: EnvironmentAuth.isServerAuthCredentialError(error)
                ? "permissions"
                : "storage",
            }),
        ),
      );
    links.set(issued.id, issued.expiresAt.epochMilliseconds);
    return {
      url: buildHubPairLink(
        { hubUrl: saved.hubUrl, route, peerId: identity.peerId },
        issued.credential,
      ),
      id: issued.id,
      expiresAt: DateTime.toUtc(issued.expiresAt),
    };
  }, lock.withPermit);

  yield* store.loadConfig.pipe(
    Effect.flatMap((config) => {
      live.saved = config;
      return config ? start(config) : Effect.void;
    }),
    Effect.catch(() => report("error", "storage")),
  );

  return ForkHub.of({
    status: SubscriptionRef.changes(status),
    update,
    forget,
    pair,
    uplink: Effect.sync(() =>
      live.saved?.enabled && allowsRemoteClients(policy)
        ? { hubUrl: live.saved.hubUrl, secret: Redacted.make(live.saved.secret) }
        : null,
    ),
  });
});

export const layer = Layer.effect(ForkHub, make);
