import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  RelayAgentActivityPublishRequest,
  type RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import {
  AGENT_ACTIVITY_PENDING_REMOVALS_SECRET,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../../cloud/config.ts";
import { EnvironmentSigningKey } from "../../cloud/environmentKeys.ts";
import * as AgentAwarenessRelay from "../../relay/AgentAwarenessRelay.ts";

const PENDING_REMOVALS_SECRET = "fork-hub-pending-removals";
/** No request goes to this address. The local client answers each one. */
const LOCAL_ORIGIN = "https://t3-hub.invalid";
const ACTIVITY_PATH = /^\/v1\/environments\/[^/]+\/threads\/([^/]+)\/agent-activity$/;

const ThreadIdsJson = Schema.fromJsonString(Schema.Array(ThreadId));
const decodeThreadIds = Schema.decodeOption(ThreadIdsJson);
const encodeThreadIds = Schema.encodeEffect(ThreadIdsJson);
const decodePublish = Schema.decodeOption(Schema.fromJsonString(RelayAgentActivityPublishRequest));

const FIXED_SECRETS: ReadonlyMap<string, string | null> = new Map([
  [RELAY_URL_SECRET, LOCAL_ORIGIN],
  [RELAY_ISSUER_SECRET, null],
  [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "local"],
  [PUBLISH_AGENT_ACTIVITY_SECRET, "true"],
]);

/** Gives the publisher its own names, so it never reads or changes the state of T3 Connect. */
const publisherSecrets = (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
  knownThreads: () => ReadonlyArray<ThreadId>,
) => {
  const refuse = (name: string) =>
    Effect.fail(new ServerSecretStore.SecretStoreNameError({ resource: name }));
  const onlyPending = <A, E>(name: string, use: (own: string) => Effect.Effect<A, E>) =>
    name === AGENT_ACTIVITY_PENDING_REMOVALS_SECRET ? use(PENDING_REMOVALS_SECRET) : refuse(name);
  return ServerSecretStore.ServerSecretStore.of({
    get: Effect.fn("HubPublisher.getSecret")(function* (name) {
      const fixed = FIXED_SECRETS.get(name);
      if (fixed !== undefined)
        return Option.map(Option.fromNullOr(fixed), (value) => new TextEncoder().encode(value));
      const bytes = yield* onlyPending(name, secrets.get);
      const pending = Option.flatMap(bytes, (value) =>
        decodeThreadIds(new TextDecoder().decode(value)),
      );
      // The publisher reads each of these threads again, so a card of the last run is corrected.
      const all = new Set([...Option.getOrElse(pending, () => []), ...knownThreads()]);
      return yield* encodeThreadIds([...all]).pipe(
        Effect.map((text) => new TextEncoder().encode(text)),
        Effect.option,
      );
    }),
    set: Effect.fn("HubPublisher.setSecret")((name, value) =>
      onlyPending(name, (own) => secrets.set(own, value)),
    ),
    remove: Effect.fn("HubPublisher.removeSecret")((name) => onlyPending(name, secrets.remove)),
    create: refuse,
    getOrCreateRandom: refuse,
  });
};

export type AcceptActivity = (
  threadId: ThreadId,
  state: RelayAgentActivityState | null,
) => Effect.Effect<boolean>;

const readPublish = (request: HttpClientRequest.HttpClientRequest, url: URL) => {
  const thread = ACTIVITY_PATH.exec(url.pathname)?.[1];
  const { body } = request;
  if (request.method !== "POST" || url.origin !== LOCAL_ORIGIN || !thread) return Option.none();
  return body._tag === "Uint8Array"
    ? Option.map(decodePublish(new TextDecoder().decode(body.body)), ({ state }) => ({
        threadId: ThreadId.make(decodeURIComponent(thread)),
        state,
      }))
    : Option.none();
};

/** Answers in place of T3's relay. A 503 makes the publisher repeat the update later. */
const localRelay = (accept: AcceptActivity) =>
  HttpClient.make((request, url) =>
    Option.match(readPublish(request, url), {
      onNone: () => Effect.succeed(new Response(null, { status: 404 })),
      onSome: ({ threadId, state }) =>
        accept(threadId, state).pipe(
          Effect.map((done) =>
            done
              ? Response.json({ ok: true, deliveries: [] })
              : new Response(null, { status: 503 }),
          ),
        ),
    }).pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response))),
  );

/**
 * Starts T3's alert publisher a second time, with a local receiver in place of T3 Connect.
 * Its logs and spans stay off: they name T3 Connect, and the spans can go to T3's own telemetry.
 */
export const startHubPublisher = Effect.fnUntraced(
  function* (
    source: AgentAwarenessRelay.AgentAwarenessSource,
    _options: {
      readonly accept: AcceptActivity;
      readonly knownThreads: () => ReadonlyArray<ThreadId>;
    },
  ) {
    const publisher = yield* AgentAwarenessRelay.makeWithSource(source);
    yield* publisher.start();
    return publisher;
  },
  (effect, _source, { accept, knownThreads }) =>
    Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const logLevel = yield* References.MinimumLogLevel;
      return yield* effect.pipe(
        Effect.provideService(References.MinimumLogLevel, "None"),
        Effect.provideService(
          ServerSecretStore.ServerSecretStore,
          publisherSecrets(secrets, knownThreads),
        ),
        Effect.provideService(
          HttpClient.HttpClient,
          localRelay((threadId, state) =>
            accept(threadId, state).pipe(
              Effect.provideService(References.MinimumLogLevel, logLevel),
            ),
          ),
        ),
      );
    }).pipe(
      Effect.provideService(
        EnvironmentSigningKey,
        EnvironmentSigningKey.of({
          publicKey: "",
          sign: Effect.fn("HubPublisher.sign")(() => Effect.succeed("local")),
        }),
      ),
      Effect.provideService(RelayTracing.RelayClientTracer, Option.none()),
      Effect.withTracerEnabled(false),
    ),
);
