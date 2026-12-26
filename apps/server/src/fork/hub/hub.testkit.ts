import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  type AuthEnvironmentScope,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { type ForkHubStatus, parseHubPairLink } from "@t3tools/contracts/forkHub";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { createNodeHubClient } from "@t3tools/fork-hub-transport/node";
import { generateIdentity } from "@t3tools/fork-hub-transport/secure";
import { makeLocalFileTracer } from "@t3tools/shared/observability";
import * as HttpObservability from "@t3tools/shared/httpObservability";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcServer from "effect/rpc/RpcServer";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The test server is a real Node server.
import * as NodeHttp from "node:http";

import { layerTestAnalytics } from "../../../testkit/AnalyticsFixtures.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../../auth/http.ts";
import { makeDpopKey } from "../../auth/dpop.testkit.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerHttp from "../../http.ts";
import { descriptorOf, layerEnvironmentAuth } from "../../peer/PeerLinks.testkit.ts";
import * as Ws from "../../ws.ts";
import * as ForkHub from "./ForkHub.ts";

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Any));

class HubTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.auth) {}

/** A T3 server with sessions, `/ws`, and request spans, on a real port. */
export const startServer = Effect.fnUntraced(function* () {
  const descriptor = descriptorOf("hub-test", "Hub test");
  const services = yield* Layer.build(layerEnvironmentAuth("t3-fork-hub-"));
  const lines: string[] = [];
  const observed = Layer.mergeAll(
    HttpObservability.layer,
    Logger.layer([
      Logger.map(Logger.formatStructured, (line) => {
        lines.push(JSON.stringify(line));
      }),
    ]),
    Layer.effect(
      Tracer.Tracer,
      makeLocalFileTracer({
        filePath: "",
        maxBytes: 1,
        maxFiles: 1,
        batchWindowMs: 1,
        sink: {
          filePath: "",
          push: (record) => lines.push(JSON.stringify(record)),
          flush: Effect.void,
          flushSync: () => {},
          close: () => Effect.void,
        },
      }),
    ),
  );
  const routes = Layer.mergeAll(
    HttpApiBuilder.layer(HubTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
    ),
    Ws.makeWsRoute(() => RpcServer.make(RpcGroup.make(), Ws.WS_RPC_SERVER_OPTIONS)),
  );
  const http = yield* Layer.build(
    HttpRouter.serve(routes, { disableListenLog: true }).pipe(
      ServerHttp.withUntracedRequests,
      Layer.provideMerge(
        NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
      ),
      Layer.provide(layerTestAnalytics),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(descriptor.environmentId),
          getDescriptor: Effect.succeed(descriptor),
        }),
      ),
      Layer.provideMerge(observed),
      Layer.provide(Layer.succeedContext(services)),
    ),
  );
  const context = Context.merge(services, http);
  const { address } = Context.get(context, HttpServer.HttpServer);
  const origin = HttpServer.formatAddress(address);
  return {
    context,
    auth: Context.get(context, EnvironmentAuth.EnvironmentAuth),
    sessions: Context.get(context, SessionStore.SessionStore),
    /** The status of a request that does not use the hub. */
    get: (path: string) =>
      HttpClient.get(`${origin}${path}`).pipe(
        Effect.map(({ status }) => status),
        Effect.provide(FetchHttpClient.layer),
      ),
    /** Each log line and each span of the server and of the hub service. */
    lines,
  };
});
export type TestServer = Effect.Success<ReturnType<typeof startServer>>;

/** Starts the hub service of a server. A second start with the same server is a restart. */
export const startHubService = Effect.fnUntraced(function* (
  server: TestServer,
  scope?: Scope.Scope,
) {
  const built = yield* Layer.buildWithScope(
    Layer.fresh(ForkHub.layer).pipe(Layer.provide(Layer.succeedContext(server.context))),
    scope ?? (yield* Effect.scope),
  );
  return Context.get(built, ForkHub.ForkHub);
});

/** Waits for a status that the test expects. */
export const awaitStatus = (
  hub: ForkHub.ForkHub["Service"],
  matches: (status: ForkHubStatus) => boolean,
) => hub.status.pipe(Stream.filter(matches), Stream.take(1), Stream.runDrain);

/** A session of the owner on the PC, which can call `pair`. */
export const ownerSession = Effect.fnUntraced(function* (
  server: TestServer,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const { sessionId } = yield* server.sessions.issue({ scopes });
  return { sessionId, scopes };
});

type DpopKey = ReturnType<typeof makeDpopKey>;

/** A phone with a hub session. It keeps its Noise key, and its DPoP key unless a test gives one. */
export const makePhone = Effect.fnUntraced(function* (
  hubSession: string,
  key: DpopKey = makeDpopKey(),
) {
  const identity = yield* Effect.promise(generateIdentity);
  const client = createNodeHubClient({
    session: async () => hubSession,
    identity: async () => identity.privateKey,
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => client.dispose()));
  const secrets: string[] = [];
  const base = { http: "" };

  const send = Effect.fnUntraced(function* (
    method: string,
    path: string,
    options: { readonly token?: string; readonly form?: Record<string, string> } = {},
  ) {
    const url = `${base.http}${path}`;
    const proof = key.sign({
      method,
      url,
      token: options.token ?? "",
      iat: Math.floor((yield* Clock.currentTimeMillis) / 1000),
    });
    secrets.push(proof);
    const response = yield* Effect.promise(() =>
      client.fetch(url, {
        method,
        headers: {
          dpop: proof,
          ...(options.token ? { authorization: `DPoP ${options.token}` } : {}),
        },
        ...(options.form ? { body: new URLSearchParams(options.form) } : {}),
      }),
    );
    const text = yield* Effect.promise(() => response.text());
    return { status: response.status, body: text === "" ? null : yield* decodeJson(text) };
  });

  const exchange = (token: string, type: string) =>
    send("POST", "/oauth/token", {
      form: {
        grant_type: AuthTokenExchangeGrantType,
        subject_token: token,
        subject_token_type: type,
        requested_token_type: AuthAccessTokenType,
      },
    });

  return {
    privateKey: identity.privateKey,
    key,
    /** Each proof, code, and token that this phone used. */
    secrets,
    send,
    /** Reads the QR code without a request. */
    scan: (link: string) => {
      const { token, ...address } = parseHubPairLink(link)!;
      base.http = client.register(address).httpBaseUrl;
      secrets.push(token, address.route, hubSession);
      return token;
    },
    exchange: (code: string) => exchange(code, AuthEnvironmentBootstrapTokenType),
    renew: (token: string) => exchange(token, AuthAccessTokenType),
    /** Opens `/ws` as the app does. `closed` gives the close code. */
    connect: Effect.fnUntraced(function* (token: string) {
      const { body } = yield* send("POST", "/api/auth/websocket-ticket/rpc", { token });
      const url = `${base.http.replace("https", "wss")}/ws`;
      const proof = key.sign({
        method: "GET",
        url: `${base.http}/ws`,
        token: body.ticket,
        iat: Math.floor((yield* Clock.currentTimeMillis) / 1000),
      });
      secrets.push(proof, body.ticket);
      const query = new URLSearchParams({
        [ORCHESTRATION_PROTOCOL_QUERY_PARAM]: String(ORCHESTRATION_PROTOCOL_VERSION),
        wsTicket: body.ticket,
        dpop: proof,
      });
      const socket = client.socket(`${url}?${query}`);
      const closed = new Promise<number>((resolve) => {
        socket.onclose = ({ code }) => resolve(code);
      });
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve, reject) => {
            socket.onopen = () => resolve();
            socket.onerror = () => reject(new Error("The socket did not open."));
          }),
      );
      return { closed };
    }),
  };
});
export type Phone = Effect.Success<ReturnType<typeof makePhone>>;

/** Scans a link and gives the access token. */
export const pairPhone = Effect.fnUntraced(function* (phone: Phone, link: string) {
  const answer = yield* phone.exchange(phone.scan(link));
  if (answer.status !== 200) return yield* Effect.die(`The pairing gave ${answer.status}.`);
  phone.secrets.push(answer.body.access_token);
  return answer.body as { readonly access_token: string; readonly scope: string };
});
