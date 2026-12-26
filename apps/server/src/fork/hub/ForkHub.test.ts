// oxlint-disable-next-line effecttsgo/node-builtin-import -- A new process shows which modules the service loads.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import { assert, describe, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayWriteScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import type { ForkHubError, ForkHubPairResult } from "@t3tools/contracts/forkHub";
import { FrameKind, hubSocketUrl } from "@t3tools/fork-hub-transport/protocol";
import { HubChannel } from "@t3tools/fork-hub-transport/channel";
import { generateIdentity, openSocket, secureSocket } from "@t3tools/fork-hub-transport/secure";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { startTestBroker } from "../../../../../packages/fork-hub-transport/test/broker.testkit.ts";
import { makeDpopKey } from "../../auth/dpop.testkit.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import type * as ForkHub from "./ForkHub.ts";
import {
  awaitStatus,
  makePhone,
  ownerSession,
  pairPhone,
  startHubService,
  startServer,
  type TestServer,
} from "./hub.testkit.ts";

const broker = Effect.acquireRelease(
  Effect.promise(() => startTestBroker()),
  (hub) => Effect.promise(() => hub.close()),
);
type Broker = Effect.Success<typeof broker>;

/** A refused loopback connection makes the service wait, and only the test clock ends that wait. */
const connected = (hub: ForkHub.ForkHub["Service"]) =>
  hub.status.pipe(
    Stream.tap(({ phase }) => (phase === "waiting" ? TestClock.adjust("2 seconds") : Effect.void)),
    Stream.filter(({ phase }) => phase === "connected"),
    Stream.take(1),
    Stream.runDrain,
  );

const turnOn = (hub: ForkHub.ForkHub["Service"], { url, secret }: Broker) =>
  hub
    .update({ hubUrl: url, enabled: true, secret: Redacted.make(secret) })
    .pipe(Effect.andThen(connected(hub)));

/** A server that is connected to a broker, with an owner session that can add phones. */
const setup = Effect.fnUntraced(function* (
  change: (server: TestServer) => TestServer = (server) => server,
) {
  const remote = yield* broker;
  const server = yield* startServer();
  const scope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  const hub = yield* startHubService(change(server), scope);
  yield* turnOn(hub, remote);
  const owner = yield* ownerSession(server, AuthStandardClientScopes);
  return {
    remote,
    server,
    hub,
    owner,
    stopService: Scope.close(scope, Exit.void),
    phone: makePhone(remote.session),
  };
});

const reasonOf = <A>(effect: Effect.Effect<A, ForkHubError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ reason }) => reason),
  );

/** The PC ends the request, and the phone gets no token. */
const assertNoAnswer = <A, E>(exit: Exit.Exit<A, E>) =>
  assert.match(
    Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "",
    /The other side cancelled the hub stream/,
  );

const DESCRIPTOR = "/.well-known/t3/environment";
const SESSION = "/api/auth/session";
const REFUSED = { status: 403, body: { code: "hub_phone_unknown" } };

const openRaw = (remote: Broker) =>
  openSocket(
    hubSocketUrl(remote.url),
    { type: "client", v: 1, route: remote.route, session: remote.session },
    (address) => new WebSocket(address),
  );

/** A connection of a phone without the checks of the client. */
const openChannel = (remote: Broker, privateKey: string) =>
  Effect.promise(async () => {
    const { wire } = await secureSocket({
      socket: await openRaw(remote),
      privateKey,
      initiator: true,
      route: remote.route,
    });
    return new HubChannel(wire);
  });

/** Replaces one method of the secret store for the hub service only. */
const withSet =
  (set: (original: ServerSecretStore.ServerSecretStore["Service"]["set"]) => typeof original) =>
  (server: TestServer): TestServer => {
    const store = Context.get(server.context, ServerSecretStore.ServerSecretStore);
    return {
      ...server,
      context: Context.add(server.context, ServerSecretStore.ServerSecretStore, {
        ...store,
        set: set(store.set),
      }),
    };
  };

describe("hub pairing", () => {
  it.effect("pairs a phone once and still knows it after a restart", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const [phone, other] = yield* Effect.all([test.phone, test.phone]);
      const { url } = yield* test.hub.pair(test.owner);
      const { access_token: token } = yield* pairPhone(phone, url);
      const session = yield* phone.send("GET", SESSION, { token });
      assert.equal(session.body.authenticated, true);

      assert.equal((yield* phone.exchange(phone.scan(url))).status, 401);
      assert.deepEqual(yield* other.exchange(other.scan(url)), REFUSED);

      yield* test.stopService;
      yield* connected(yield* startHubService(test.server));
      assert.equal((yield* phone.send("GET", SESSION, { token })).status, 200);
    }).pipe(Effect.scoped),
  );

  it.effect("opens only the two pairing requests, and only for ten minutes", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = yield* test.phone;
      const { url, id } = yield* test.hub.pair(test.owner);
      const code = phone.scan(url);
      const { access_token: token } = yield* test.server.sessions
        .issue({ method: "dpop-access-token", proofKeyThumbprint: phone.key.thumbprint })
        .pipe(Effect.map((session) => ({ access_token: session.token })));
      assert.equal((yield* phone.send("GET", DESCRIPTOR)).status, 200);
      assert.deepEqual(yield* phone.send("GET", SESSION, { token }), REFUSED);

      yield* TestClock.adjust(Duration.seconds(601));
      assert.deepEqual(yield* phone.send("GET", DESCRIPTOR), REFUSED);
      assert.deepEqual(yield* phone.exchange(code), REFUSED);

      const second = yield* test.hub.pair(test.owner);
      assert.notEqual(second.id, id);
      assert.equal((yield* phone.send("GET", DESCRIPTOR)).status, 200);
      yield* test.hub.forget;
      yield* turnOn(test.hub, test.remote);
      assert.deepEqual(yield* phone.send("GET", DESCRIPTOR), REFUSED);
    }).pipe(Effect.scoped),
  );

  it.effect("does not take a stolen token for a pairing", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const key = makeDpopKey();
      const [phone, thief] = yield* Effect.all([
        makePhone(test.remote.session, key),
        makePhone(test.remote.session, key),
      ]);
      const { access_token: token } = yield* pairPhone(
        phone,
        (yield* test.hub.pair(test.owner)).url,
      );
      yield* TestClock.adjust("1 minute");
      thief.scan((yield* test.hub.pair(test.owner)).url);
      assert.deepEqual(yield* thief.send("GET", SESSION, { token }), REFUSED);
      assertNoAnswer(yield* Effect.exit(thief.renew(token)));
      assert.deepEqual(yield* thief.send("GET", SESSION, { token }), REFUSED);
      assert.equal((yield* phone.renew(token)).status, 200);
    }).pipe(Effect.scoped),
  );

  it.effect("does not take a stolen token when a phone uses the link at the same time", () =>
    Effect.gen(function* () {
      const saving = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const hold = { on: false };
      const test = yield* setup(
        withSet(
          (set) => (name, value) =>
            hold.on && name === "fork-hub-phones"
              ? Deferred.succeed(saving, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(set(name, value)),
                )
              : set(name, value),
        ),
      );
      const key = makeDpopKey();
      const owned = yield* makePhone(test.remote.session, key);
      const thief = yield* makePhone(test.remote.session, key);
      const { access_token: token } = yield* pairPhone(
        owned,
        (yield* test.hub.pair(test.owner)).url,
      );
      yield* TestClock.adjust("1 minute");
      const [first, second] = yield* Effect.all([test.phone, test.phone]);
      const [one, two] = yield* Effect.all([test.hub.pair(test.owner), test.hub.pair(test.owner)]);
      const changes = yield* Queue.unbounded<string | undefined>();
      yield* test.server.sessions.streamChanges.pipe(
        Stream.runForEach((change) =>
          change.type === "clientUpserted"
            ? Queue.offer(changes, change.clientSession.proofKeyThumbprint)
            : Effect.void,
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      hold.on = true;
      yield* Effect.forkScoped(first.exchange(first.scan(one.url)));
      yield* Deferred.await(saving);
      thief.scan(two.url);
      const stolen = yield* Effect.forkScoped(Effect.exit(thief.renew(token)));
      yield* Queue.take(changes);
      assert.equal(yield* Queue.take(changes), key.thumbprint);
      yield* Effect.forkScoped(second.exchange(second.scan(two.url)));
      assert.equal(yield* Queue.take(changes), second.key.thumbprint);
      yield* Deferred.succeed(release, undefined);
      assertNoAnswer(yield* Fiber.join(stolen));
      assert.deepEqual(yield* thief.send("GET", SESSION, { token }), REFUSED);
    }).pipe(Effect.scoped),
  );

  it.effect("does not take another code of the server for a hub pairing", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = yield* test.phone;
      phone.scan((yield* test.hub.pair(test.owner)).url);
      const other = yield* test.server.auth.createPairingLink({
        scopes: [AuthOrchestrationReadScope],
      });
      assertNoAnswer(yield* Effect.exit(phone.exchange(other.credential)));
      assert.deepEqual(yield* phone.send("GET", SESSION), REFUSED);
    }).pipe(Effect.scoped),
  );

  it.effect("gives a phone the rights of the caller without device management", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const [phone, narrow] = yield* Effect.all([test.phone, test.phone]);
      const full = yield* pairPhone(phone, (yield* test.hub.pair(test.owner)).url);
      const scopes = full.scope.split(" ");
      assert.include(scopes, AuthOrchestrationOperateScope);
      assert.notInclude(scopes, AuthAccessWriteScope);
      assert.notInclude(scopes, AuthRelayWriteScope);

      const reader = yield* ownerSession(test.server, [
        AuthOrchestrationReadScope,
        AuthAccessWriteScope,
      ]);
      const small = yield* pairPhone(narrow, (yield* test.hub.pair(reader)).url);
      assert.equal(small.scope, AuthOrchestrationReadScope);

      const manager = yield* ownerSession(test.server, [AuthAccessWriteScope]);
      assert.equal(yield* reasonOf(test.hub.pair(manager)), "permissions");
      yield* test.server.sessions.revoke(reader.sessionId);
      assert.equal(yield* reasonOf(test.hub.pair(reader)), "permissions");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps both links when the owner opens two at once", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const pairs = yield* Effect.all([test.hub.pair(test.owner), test.hub.pair(test.owner)], {
        concurrency: "unbounded",
      });
      const codes = yield* Effect.forEach(
        pairs,
        ({ url }: ForkHubPairResult) =>
          Effect.gen(function* () {
            const phone = yield* test.phone;
            const { access_token: token } = yield* pairPhone(phone, url);
            return (yield* phone.send("GET", SESSION, { token })).status;
          }),
        { concurrency: "unbounded" },
      );
      assert.deepEqual(codes, [200, 200]);
    }).pipe(Effect.scoped),
  );
});

describe("hub phones and sessions", () => {
  it.effect("closes the socket and the gate when the owner revokes the session", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = yield* test.phone;
      const { access_token: token } = yield* pairPhone(
        phone,
        (yield* test.hub.pair(test.owner)).url,
      );
      const socket = yield* phone.connect(token);
      const idle = yield* openChannel(test.remote, phone.privateKey);
      yield* Effect.promise(async () => {
        const stream = await idle.open({ type: "http", method: "GET", path: DESCRIPTOR });
        await stream.end();
        await stream.next();
      });
      yield* test.server.sessions.revokeByProofKey(phone.key.thumbprint);
      yield* Effect.promise(() => Promise.all([socket.closed, idle.done.catch(() => {})]));
      assert.deepEqual(yield* phone.send("GET", SESSION, { token }), REFUSED);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a phone that paired again when its old session ends", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = yield* test.phone;
      yield* pairPhone(phone, (yield* test.hub.pair(test.owner)).url);
      const [old] = (yield* test.server.sessions.listActive()).filter(
        (session) => session.proofKeyThumbprint === phone.key.thumbprint,
      );
      const { access_token: token } = yield* pairPhone(
        phone,
        (yield* test.hub.pair(test.owner)).url,
      );
      yield* test.server.sessions.revoke(old!.sessionId);
      yield* test.stopService;
      yield* connected(yield* startHubService(test.server));
      assert.equal((yield* phone.send("GET", SESSION, { token })).status, 200);
    }).pipe(Effect.scoped),
  );

  it.effect("drops a phone whose session ends while the list is written", () =>
    Effect.gen(function* () {
      const writing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const dropped = yield* Deferred.make<void>();
      const test = yield* setup(
        withSet((set) => (name, value) => {
          if (name !== "fork-hub-phones") return set(name, value);
          return new TextDecoder().decode(value) === "[]"
            ? set(name, value).pipe(Effect.andThen(Deferred.succeed(dropped, undefined)))
            : Deferred.succeed(writing, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(set(name, value)),
              );
        }),
      );
      const phone = yield* test.phone;
      const code = phone.scan((yield* test.hub.pair(test.owner)).url);
      yield* Effect.forkScoped(Effect.exit(phone.exchange(code)));
      yield* Deferred.await(writing);
      yield* test.server.sessions.revokeByProofKey(phone.key.thumbprint);
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(dropped);
      assert.deepEqual(yield* phone.send("GET", SESSION), REFUSED);
    }).pipe(Effect.scoped),
  );

  it.effect("drops a phone whose session expired", () =>
    Effect.gen(function* () {
      const dropped = yield* Deferred.make<void>();
      const test = yield* setup(
        withSet(
          (set) => (name, value) =>
            set(name, value).pipe(
              Effect.tap(() =>
                name === "fork-hub-phones" && new TextDecoder().decode(value) === "[]"
                  ? Deferred.succeed(dropped, undefined)
                  : Effect.void,
              ),
            ),
        ),
      );
      const phone = yield* test.phone;
      yield* pairPhone(phone, (yield* test.hub.pair(test.owner)).url);
      yield* TestClock.adjust("365 days");
      yield* Deferred.await(dropped);
      assert.deepEqual(yield* phone.send("GET", SESSION), REFUSED);
    }).pipe(Effect.scoped),
  );

  it.effect("ends the session of a phone that it cannot store", () =>
    Effect.gen(function* () {
      const test = yield* setup(
        withSet(
          (set) => (name, value) =>
            name === "fork-hub-phones"
              ? Effect.fail(
                  new ServerSecretStore.SecretStorePersistError({ resource: name, cause: "full" }),
                )
              : set(name, value),
        ),
      );
      const phone = yield* test.phone;
      const code = phone.scan((yield* test.hub.pair(test.owner)).url);
      assertNoAnswer(yield* Effect.exit(phone.exchange(code)));
      assert.isEmpty(
        (yield* test.server.sessions.listActive()).filter((session) => session.proofKeyThumbprint),
      );
    }).pipe(Effect.scoped),
  );
});

describe("hub settings", () => {
  it.effect("sends a saved secret only to its own hub", () =>
    Effect.gen(function* () {
      const [remote, other] = yield* Effect.all([broker, broker]);
      const hub = yield* startHubService(yield* startServer());
      const on = { hubUrl: remote.url, enabled: true };
      assert.equal(yield* reasonOf(hub.update(on)), "secret");
      yield* turnOn(hub, remote);
      assert.equal(yield* reasonOf(hub.update({ ...on, hubUrl: other.url })), "secret");
      assert.isEmpty(other.registrations);
      assert.equal(
        yield* reasonOf(hub.update({ ...on, hubUrl: "http://hub.example.com" })),
        "address",
      );
      assert.equal(yield* reasonOf(hub.update({ ...on, hubUrl: `${remote.url}/v1` })), "address");
      assert.equal(Redacted.value((yield* hub.uplink)!.secret), remote.secret);
      assert.deepInclude(yield* hub.update({ ...on, enabled: false }), {
        phase: "off",
        hasSecret: true,
      });
      assert.isNull(yield* hub.uplink);
    }).pipe(Effect.scoped),
  );

  it.effect("ends in the last state when a change arrives while it connects", () =>
    Effect.gen(function* () {
      const [remote, other] = yield* Effect.all([broker, broker]);
      const server = yield* startServer();
      const hub = yield* startHubService(server);
      const owner = yield* ownerSession(server, AuthStandardClientScopes);
      const change = ({ url, secret }: Broker) =>
        hub.update({ hubUrl: url, enabled: true, secret: Redacted.make(secret) });
      assert.equal((yield* change(remote)).phase, "connecting");
      assert.equal(yield* reasonOf(hub.pair(owner)), "not-connected");
      yield* change(other);
      yield* connected(hub);
      assert.equal((yield* hub.uplink)?.hubUrl, other.url);
      yield* change(remote);
      assert.deepInclude(yield* hub.forget, { phase: "off", hasSecret: false, hubUrl: "" });
      assert.isNull(yield* hub.uplink);
      assert.equal(yield* reasonOf(hub.pair(owner)), "not-connected");
      const restarted = yield* startHubService(server);
      yield* awaitStatus(restarted, ({ phase, hasSecret }) => phase === "off" && !hasSecret);
    }).pipe(Effect.scoped),
  );

  it.effect("stays off when the policy refuses remote clients", () =>
    Effect.gen(function* () {
      const remote = yield* broker;
      const server = yield* startServer();
      const policy = yield* Layer.build(
        ManagedPolicy.layerTest({
          schemaVersion: 1,
          organization: "Example",
          limits: { clients: ["desktop", "local-browser"] },
        }).pipe(Layer.provide(Layer.succeedContext(server.context))),
      );
      const hub = yield* startHubService({
        ...server,
        context: Context.merge(server.context, policy),
      });
      const input = {
        hubUrl: remote.url,
        enabled: true,
        secret: Redacted.make(remote.secret),
      };
      assert.equal(yield* reasonOf(hub.update(input)), "policy");
      assert.isEmpty(remote.registrations);
    }).pipe(Effect.scoped),
  );
});

describe("hub safety", () => {
  it.effect("keeps the route, sessions, codes, and proofs out of logs, spans, and results", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = yield* test.phone;
      const link = yield* test.hub.pair(test.owner);
      const { access_token: token } = yield* pairPhone(phone, link.url);
      yield* phone.connect(token);
      yield* phone.send("GET", SESSION, { token });
      yield* phone.exchange("NOT-A-CODE");
      yield* phone.send("POST", "/oauth/token", { form: { grant_type: "broken" } });
      yield* phone.send("GET", "/api/voice/missing", { token });
      yield* test.server.sessions.revokeByProofKey(phone.key.thumbprint);
      assert.equal(yield* test.server.get("/api/auth/session?wsTicket=direct-ticket"), 200);

      const results = yield* Effect.all([
        test.hub.update({ hubUrl: test.remote.url, enabled: false }),
        Effect.flip(test.hub.update({ hubUrl: "http://a.example.com", enabled: true })),
        test.hub.forget,
      ]);
      const text = [...test.server.lines, JSON.stringify(results)].join("\n");
      assert.include(text, "/api/auth/session?wsTicket=");
      assert.notInclude(text, "direct-ticket");
      const identity = yield* ServerSecretStore.ServerSecretStore.pipe(
        Effect.flatMap((store) => store.get("fork-hub-identity")),
        Effect.map((bytes) => JSON.parse(new TextDecoder().decode(Option.getOrThrow(bytes)))),
        Effect.provideContext(test.server.context),
      );
      const secrets = [
        ...phone.secrets,
        test.remote.route,
        test.remote.secret,
        identity.privateKey as string,
      ];
      // The assertion names only the position, so that a failure prints no value.
      assert.deepEqual(
        secrets.flatMap((secret, index) => (text.includes(secret) ? [index] : [])),
        [],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("survives a hub and a phone that send garbage, and a hub that goes away", () =>
    Effect.gen(function* () {
      const failures: unknown[] = [];
      const onFailure = (error: unknown) => failures.push(error);
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.on("unhandledRejection", onFailure);
          process.on("uncaughtExceptionMonitor", onFailure);
        }),
        () =>
          Effect.sync(() => {
            process.off("unhandledRejection", onFailure);
            process.off("uncaughtExceptionMonitor", onFailure);
          }),
      );
      const test = yield* setup();
      const phone = yield* test.phone;
      const { access_token: token } = yield* pairPhone(
        phone,
        (yield* test.hub.pair(test.owner)).url,
      );
      yield* phone.connect(token);

      const identity = yield* Effect.promise(generateIdentity);
      yield* Effect.promise(async () => {
        const raw = await openRaw(test.remote);
        raw.socket.send(new Uint8Array(5000).fill(7));
        await raw.closed;
      });
      const channel = yield* openChannel(test.remote, identity.privateKey);
      yield* Effect.promise(async () => {
        await channel.open("not a request");
        await channel.open({ type: "http", method: "GET", path: "//evil.example.com/" });
        await channel.open({ type: "http", method: "GET", path: "/%", headers: [["a\n", "b"]] });
        await channel.send(FrameKind.Head, 4_000_000_000, new Uint8Array([1, 2, 3]));
        await channel.send(FrameKind.Open, 99, new Uint8Array([123]));
        await channel.done.catch(() => {});
      });
      assert.equal((yield* phone.send("GET", SESSION, { token })).status, 200);

      yield* Effect.promise(() => test.remote.close());
      yield* awaitStatus(
        test.hub,
        ({ phase, problem }) => phase === "waiting" && problem === "unreachable",
      );
      assert.equal(yield* test.server.get(DESCRIPTOR), 200);
      assert.deepEqual(failures, []);
    }).pipe(Effect.scoped),
  );

  it.live("loads no libp2p code before a hub is set up", () =>
    Effect.gen(function* () {
      const script = `
        const loaded = [];
        require("node:module").registerHooks({
          load: (url, context, next) => (loaded.push(url), next(url, context)),
        });
        import("./src/fork/hub/ForkHub.ts").then(() => {
          console.log(JSON.stringify([
            loaded.some((url) => url.includes("fork/hub/ForkHub.ts")),
            loaded.filter((url) => /libp2p|fork-hub-transport.src.(?!protocol)/.test(url)).length,
          ]));
          process.exit(0);
        });`;
      const { stdout } = yield* Effect.promise(() =>
        NodeUtil.promisify(NodeChildProcess.execFile)(process.execPath, ["-e", script], {
          cwd: new URL("../../..", import.meta.url),
        }),
      );
      assert.deepEqual(JSON.parse(stdout), [true, 0]);
    }),
  );
});
