import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  AuthStandardClientScopes,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import {
  type AuthSessionId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ForkHubPushRegisterInput } from "@t3tools/contracts/forkHub";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { makeLocalFileTracer } from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { layerEnvironmentAuth } from "../../peer/PeerLinks.testkit.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ForkHub from "./ForkHub.ts";
import * as ForkHubPush from "./ForkHubPush.ts";
import { makePushKeys, openSealed } from "./hubSeal.testkit.ts";

const NOW = "2026-12-26T12:00:00.000Z";
const at = (seconds: number) => DateTime.add(DateTime.makeUnsafe(NOW), { seconds });
const PROJECT_TITLE = "Private project";
const [A, B] = [ThreadId.make("thread-a"), ThreadId.make("thread-b")];

const project: Project = {
  id: ProjectId.make("project"),
  title: PROJECT_TITLE,
  workspaceRoot: "/workspace",
  defaultModelSelection: null,
  scripts: [],
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
};

const shell = (id: ThreadId, overrides: Partial<OrchestrationV2ThreadShell> = {}) =>
  ({
    id,
    projectId: project.id,
    title: `Private title ${id}`,
    modelSelection: { model: "test-model" },
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    activeRunId: null,
    hasActionableProposedPlan: false,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunCompletedAt: null,
    updatedAt: at(0),
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

const waiting = (id: ThreadId, seconds: number, request = "request-1") =>
  shell(id, {
    updatedAt: at(seconds),
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(request),
      kind: "command",
      createdAt: at(seconds),
    },
  });

const finished = (id: ThreadId, seconds: number) =>
  shell(id, { status: "completed", updatedAt: at(seconds), latestRunCompletedAt: at(seconds) });

/** A fake hub that follows the contract of `POST /v1/push`. */
const makeHub = Effect.fnUntraced(function* () {
  const arrived = yield* Queue.unbounded<{
    readonly url: string;
    readonly init: RequestInit;
    readonly body: Record<string, unknown>;
  }>();
  const uplink = yield* SubscriptionRef.make<string | null>("secret-1");
  const answers: { next: (token: string) => Response | Promise<Response> } = {
    next: () => Response.json({ status: "sent" }),
  };
  return {
    arrived,
    answers,
    /** Changes the secret of the PC. Null turns the hub off. */
    setSecret: (secret: string | null) => SubscriptionRef.set(uplink, secret),
    service: {
      status: Stream.map(SubscriptionRef.changes(uplink), (secret) => ({
        hubUrl: "https://hub.test",
        enabled: secret !== null,
        hasSecret: true,
        phase: "connected" as const,
        problem: null,
      })),
      uplink: Effect.map(SubscriptionRef.get(uplink), (secret) =>
        secret === null ? null : { hubUrl: "https://hub.test", secret: Redacted.make(secret) },
      ),
    } as unknown as ForkHub.ForkHub["Service"],
    fetch: Object.assign(
      async (url: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
        const body = JSON.parse(String(init.body));
        Queue.offerUnsafe(arrived, { url: String(url), init, body });
        return answers.next(body.token);
      },
      { preconnect: () => {} },
    ) as typeof globalThis.fetch,
  };
});

/** Keeps the files in memory, and records each name that the service uses. */
const makeSecrets = () => {
  const files = new Map<string, Uint8Array>();
  const names = new Set<string>();
  return {
    names,
    text: () => [...files.values()].map((value) => new TextDecoder().decode(value)).join("\n"),
    service: {
      get: (name: string) =>
        Effect.sync(() => {
          names.add(name);
          return Option.fromUndefinedOr(files.get(name));
        }),
      set: (name: string, value: Uint8Array) =>
        Effect.sync(() => {
          names.add(name);
          files.set(name, value);
        }),
      remove: (name: string) => Effect.sync(() => void files.delete(name)),
    } as unknown as ServerSecretStore.ServerSecretStore["Service"],
  };
};

const setup = Effect.fnUntraced(function* () {
  yield* TestClock.setTime(at(0).epochMilliseconds);
  const auth = yield* Layer.build(
    layerEnvironmentAuth("t3-fork-hub-push-").pipe(Layer.provide(NodeServices.layer)),
  );
  const sessions = Context.get(auth, SessionStore.SessionStore);
  const hub = yield* makeHub();
  const secrets = makeSecrets();
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
  const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const work = { snapshots: 0 };
  const lines: string[] = [];
  const layerObserved = Layer.mergeAll(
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
  const threads = {
    getAgentAwarenessSnapshot: (threadId?: ThreadId) =>
      Effect.sync(() => {
        if (threadId === undefined) work.snapshots += 1;
        return {
          threads: [...shells.values()].filter(
            ({ id }) => threadId === undefined || id === threadId,
          ),
        };
      }),
    getThreadShell: (threadId: ThreadId) => Effect.succeed(shells.get(threadId) ?? null),
    streamReactorEvents: () => Stream.fromPubSub(events),
  } as unknown as ThreadManagement.ThreadManagementService["Service"];
  const projects = {
    snapshot: Effect.succeed({ projects: [project], updatedAt: NOW }),
    getById: () => Effect.succeedSome(project),
  } as unknown as ProjectService.ProjectService["Service"];

  /** Starts the service. A second start with the same files is a restart. */
  const start = Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const built = yield* Layer.buildWithScope(
      Layer.fresh(ForkHubPush.layer).pipe(
        Layer.provide(Layer.succeed(ForkHub.ForkHub, hub.service)),
        Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, secrets.service)),
        Layer.provide(Layer.succeed(ThreadManagement.ThreadManagementService, threads)),
        Layer.provide(Layer.succeed(ProjectService.ProjectService, projects)),
        Layer.provideMerge(layerObserved),
        Layer.provide(Layer.succeedContext(auth)),
      ),
      scope,
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, hub.fetch));
    return {
      push: Context.get(built, ForkHubPush.ForkHubPush),
      stop: Scope.close(scope, Exit.void),
      /** Records the span of a call, as the server does for a request. */
      observe: Effect.provideService(Tracer.Tracer, Context.get(built, Tracer.Tracer)),
    };
  });

  const session = (scopes: ReadonlyArray<AuthEnvironmentScope> = AuthStandardClientScopes) =>
    Effect.map(sessions.issue({ scopes }), ({ sessionId }) => sessionId);

  return {
    hub,
    secrets,
    sessions,
    session,
    work,
    lines,
    start,
    /** Changes a thread as the orchestrator does. */
    change: (next: OrchestrationV2ThreadShell) =>
      Effect.suspend(() => {
        shells.set(next.id, next);
        return PubSub.publish(events, {
          type: "thread.metadata-updated",
          threadId: next.id,
          payload: {},
        } as unknown as OrchestrationV2DomainEvent);
      }),
    /** The next message at the hub, as the phone reads it. */
    next: (phone: TestPhone) =>
      Effect.map(Queue.take(hub.arrived), ({ body, init, url }) => {
        assert.equal(body.token, Redacted.value(phone.input.token));
        return {
          url,
          init,
          body,
          clear: JSON.parse(openSealed(String(body.sealed), phone.keys)) as Record<string, string>,
        };
      }),
    /** The kind and the token of each message that nobody read yet. */
    rest: Effect.map(Queue.clear(hub.arrived), (messages) =>
      messages.map(({ body }) => `${body.kind} ${body.token}`),
    ),
  };
});
type Test = Effect.Success<ReturnType<typeof setup>>;

interface TestPhone {
  readonly keys: ReturnType<typeof makePushKeys>;
  readonly input: ForkHubPushRegisterInput;
}

const makePhone = (
  name: string,
  preferences: Partial<ForkHubPushRegisterInput["preferences"]> = {},
): TestPhone => {
  const keys = makePushKeys();
  return {
    keys,
    input: {
      deviceId: `device-${name}`,
      userId: `user-${name}`,
      token: Redacted.make(`token-${name}`),
      package: "com.example.app",
      publicKey: keys.publicKey,
      authSecret: Redacted.make(keys.authSecret),
      preferences: {
        liveActivitiesEnabled: true,
        notificationsEnabled: true,
        notifyOnApproval: true,
        notifyOnInput: true,
        notifyOnCompletion: true,
        notifyOnFailure: true,
        ...preferences,
      },
    },
  };
};

/** Registers a phone and takes its first card. Then the publisher runs. */
const addPhone = Effect.fnUntraced(function* (
  test: Test,
  push: ForkHubPush.ForkHubPush["Service"],
  phone: TestPhone,
) {
  const sessionId = yield* test.session();
  yield* push.register(sessionId, phone.input);
  assert.equal((yield* test.next(phone)).body.kind, "activity");
  return sessionId;
});

const reasonOf = <A, Reason>(effect: Effect.Effect<A, { readonly reason: Reason }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ reason }) => reason),
  );

describe("hub alerts", () => {
  it.effect("sends one sealed alert to each phone, and only the contract fields to the hub", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const [one, two] = [makePhone("one"), makePhone("two", { liveActivitiesEnabled: false })];
      yield* addPhone(test, push, one);
      yield* addPhone(test, push, two);
      yield* test.change(waiting(A, 5));
      const messages = [yield* test.next(one), yield* test.next(two)];
      messages.forEach(({ url, init, body, clear }) => {
        assert.equal(url, "https://hub.test/v1/push");
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer secret-1");
        assert.equal(init.redirect, "manual");
        assert.deepEqual(Object.keys(body).sort(), ["kind", "package", "sealed", "token", "v"]);
        assert.equal(body.kind, "alert");
        assert.equal(clear.alert_title, `Private title ${A}`);
        assert.equal(clear.alert_body, `Approval: ${PROJECT_TITLE}`);
        assert.equal(clear.alert_path, `/threads/${clear.source}/${A}`);
      });
      yield* test.change(shell(A, { updatedAt: at(6) }));
      const card = yield* test.next(one);
      assert.equal(card.body.kind, "activity");
      assert.match(String(card.body.collapse), /^[\w-]{22}$/);
      yield* TestClock.adjust("10 seconds");
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("repeats an alert only for the phone that the hub did not reach", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const [one, two] = [makePhone("one"), makePhone("two")];
      yield* addPhone(test, push, one);
      yield* addPhone(test, push, two);
      test.hub.answers.next = (token) =>
        token === "token-two"
          ? new Response("bad gateway", { status: 502 })
          : Response.json({ status: "sent" });
      yield* test.change(waiting(A, 5));
      yield* test.next(one);
      const lost = yield* test.next(two);
      test.hub.answers.next = () => Response.json({ status: "sent" });
      yield* TestClock.adjust("1 second");
      const repeated = yield* test.next(two);
      assert.equal(repeated.clear.alert_id, lost.clear.alert_id);
      yield* TestClock.adjust("3 minutes");
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("sends one alert for each of two threads that finish together", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const phone = makePhone("one", { liveActivitiesEnabled: false });
      yield* addPhone(test, push, phone);
      yield* test.change(finished(A, 5));
      yield* test.change(finished(B, 5));
      yield* TestClock.adjust("6 seconds");
      const titles = [yield* test.next(phone), yield* test.next(phone)].map(
        ({ clear }) => clear.alert_title,
      );
      assert.sameMembers(titles, [`Private title ${A}`, `Private title ${B}`]);
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("does no work without a phone or without a hub", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      yield* test.change(waiting(A, 0));
      yield* TestClock.adjust("10 minutes");
      yield* test.hub.setSecret(null);
      const sessionId = yield* test.session();
      yield* push.register(sessionId, makePhone("one").input);
      yield* TestClock.adjust("10 minutes");
      assert.equal(test.work.snapshots, 0);
      assert.deepEqual(yield* test.rest, []);

      yield* test.hub.setSecret("secret-1");
      yield* Queue.take(test.hub.arrived);
      yield* TestClock.adjust("2 seconds");
      const before = test.work.snapshots;
      assert.isAbove(before, 0);
      yield* push.unregister(sessionId);
      yield* test.change(waiting(B, 0));
      yield* TestClock.adjust("10 minutes");
      assert.equal(test.work.snapshots, before);
      assert.notInclude(test.secrets.text(), "token-one");
    }).pipe(Effect.scoped),
  );
});

describe("hub alert sessions", () => {
  it.effect("ends the alerts of a revoked session, also while a message is on its way", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const [lost, kept] = [makePhone("lost"), makePhone("kept")];
      const lostSession = yield* addPhone(test, push, lost);
      yield* addPhone(test, push, kept);
      const answer = Promise.withResolvers<Response>();
      test.hub.answers.next = (token) =>
        token === "token-lost" ? answer.promise : Response.json({ status: "sent" });
      yield* test.change(waiting(A, 5));
      yield* test.next(lost);
      yield* test.next(kept);
      yield* test.sessions.revoke(lostSession);
      yield* TestClock.adjust("1 millis");
      assert.notInclude(test.secrets.text(), "token-lost");
      answer.resolve(Response.json({ status: "sent" }));

      yield* test.change(waiting(B, 6));
      yield* test.next(kept);
      yield* test.change(shell(B, { updatedAt: at(7) }));
      yield* test.next(kept);
      assert.deepEqual(yield* test.rest, []);
      assert.notInclude(test.secrets.text(), "lost");
      assert.include(test.secrets.text(), "token-kept");
    }).pipe(Effect.scoped),
  );

  it.effect("ends the alerts of a session that expires without an event", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const [short, kept] = [makePhone("short"), makePhone("kept")];
      const { sessionId } = yield* test.sessions.issue({
        scopes: AuthStandardClientScopes,
        ttl: Duration.minutes(1),
      });
      yield* push.register(sessionId, short.input);
      yield* test.next(short);
      // The list of active sessions keeps an expired session while it has a socket.
      yield* test.sessions.markConnected(sessionId);
      yield* addPhone(test, push, kept);
      yield* TestClock.adjust("61 seconds");
      yield* test.change(waiting(A, 61));
      yield* test.next(kept);
      yield* test.change(shell(A, { updatedAt: at(62) }));
      yield* test.next(kept);
      assert.deepEqual(yield* test.rest, []);
      assert.notInclude(test.secrets.text(), "token-short");
    }).pipe(Effect.scoped),
  );

  it.effect("lets a session change only its own phone", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const owner = makePhone("owner");
      yield* addPhone(test, push, owner);

      const thief = makePhone("thief");
      const thiefSession = yield* test.session();
      yield* push.register(thiefSession, { ...thief.input, token: owner.input.token });
      yield* Queue.take(test.hub.arrived);
      yield* push.unregister(thiefSession);
      yield* push.unregister(yield* test.session());
      yield* test.change(waiting(A, 5));
      assert.equal((yield* test.next(owner)).body.kind, "alert");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a session without the scope, an ended session, and a broken key", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const { input } = makePhone("one");
      const blind = yield* test.session([AuthRelayReadScope]);
      const ended = yield* test.session([AuthOrchestrationReadScope]);
      yield* test.sessions.revoke(ended);
      const broken = Buffer.concat([Uint8Array.of(4), Buffer.alloc(64, 7)]).toString("base64url");
      assert.equal(yield* reasonOf(push.register(blind, input)), "permissions");
      assert.equal(yield* reasonOf(push.register(ended, input)), "permissions");
      assert.equal(
        yield* reasonOf(push.register(yield* test.session(), { ...input, publicKey: broken })),
        "registration",
      );
      assert.notInclude(test.secrets.text(), "token-one");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps at most twenty phones", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.hub.setSecret(null);
      const { push } = yield* test.start;
      const add = (name: string) =>
        Effect.tap(Effect.orDie(test.session()), (sessionId) =>
          push.register(sessionId, makePhone(name).input),
        );
      const ids: ReadonlyArray<AuthSessionId> = yield* Effect.forEach(
        Array.from({ length: 20 }, (_, index) => `${index}`),
        add,
      );
      assert.equal(yield* reasonOf(Effect.asVoid(add("more"))), "registration");
      yield* push.register(ids[0]!, makePhone("again").input);
      yield* push.unregister(ids[1]!);
      yield* add("more");
    }).pipe(Effect.scoped),
  );

  it.effect("moves a phone that pairs again to its new session, without a repeat", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const phone = makePhone("one");
      const old = yield* addPhone(test, push, phone);
      yield* test.change(waiting(A, 5));
      assert.equal((yield* test.next(phone)).body.kind, "alert");
      yield* addPhone(test, push, phone);
      yield* test.sessions.revoke(old);
      yield* test.change(waiting(B, 6));
      const alert = yield* test.next(phone);
      assert.equal(alert.clear.alert_title, `Private title ${B}`);
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );
});

describe("hub alert delivery", () => {
  it.effect.each([true, false])("does not repeat an alert after a restart, card %s", (card) =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = makePhone("one", { liveActivitiesEnabled: card });
      const first = yield* test.start;
      yield* addPhone(test, first.push, phone);
      yield* test.change(waiting(A, 5));
      assert.equal((yield* test.next(phone)).body.kind, "alert");
      yield* test.change(waiting(B, 6));
      assert.equal((yield* test.next(phone)).body.kind, "alert");
      yield* first.stop;

      // The time of a thread can move without a new wait.
      yield* test.change(waiting(A, 20));
      yield* test.change(waiting(B, 21));
      yield* test.start;
      yield* TestClock.adjust("10 seconds");
      assert.notInclude((yield* test.rest).join(), "alert");

      yield* test.change(waiting(A, 40, "request-2"));
      yield* TestClock.adjust("1 second");
      yield* test.change(finished(B, 45));
      yield* TestClock.adjust("6 seconds");
      const later = yield* test.rest;
      assert.equal(later.filter((entry) => entry.startsWith("alert")).length, card ? 1 : 2);
    }).pipe(Effect.scoped),
  );

  it.effect("sends an alert after a restart when the hub was away before it", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = makePhone("one");
      const first = yield* test.start;
      yield* addPhone(test, first.push, phone);
      yield* test.change(shell(A));
      yield* test.next(phone);
      test.hub.answers.next = () => Promise.reject(new Error("offline"));
      yield* test.change(finished(A, 5));
      yield* TestClock.adjust("6 seconds");
      assert.equal((yield* test.next(phone)).body.kind, "alert");
      yield* first.stop;
      yield* test.rest;

      test.hub.answers.next = () => Response.json({ status: "sent" });
      yield* test.start;
      yield* TestClock.adjust("10 seconds");
      const alert = yield* test.next(phone);
      assert.equal(alert.clear.alert_title, `Private title ${A}`);
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("corrects the card after a restart when the work ended in between", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const phone = makePhone("one");
      const first = yield* test.start;
      yield* addPhone(test, first.push, phone);
      yield* test.change(waiting(A, 5));
      yield* test.next(phone);
      yield* first.stop;
      yield* test.change(shell(A, { status: "idle", updatedAt: at(10) }));
      yield* test.start;
      yield* TestClock.adjust("10 seconds");
      const { body, clear } = yield* test.next(phone);
      assert.equal(body.kind, "activity");
      assert.equal(clear.active, "false");
    }).pipe(Effect.scoped),
  );

  it.effect("sends a missed alert before the card when the phone connects again", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const phone = makePhone("one");
      const sessionId = yield* addPhone(test, push, phone);
      test.hub.answers.next = () => new Response(null, { status: 503 });
      yield* test.change(waiting(A, 5));
      yield* test.next(phone);
      yield* push.register(sessionId, phone.input);
      yield* test.next(phone);
      assert.deepEqual(yield* test.rest, []);
      test.hub.answers.next = () => Response.json({ status: "sent" });
      yield* TestClock.adjust("1 second");
      assert.equal((yield* test.next(phone)).body.kind, "alert");
      assert.equal((yield* test.next(phone)).body.kind, "activity");
      yield* TestClock.adjust("3 minutes");
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a new token when the hub does not know the old one", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const phone = makePhone("one");
      const sessionId = yield* addPhone(test, push, phone);
      const answer = Promise.withResolvers<Response>();
      test.hub.answers.next = (token) =>
        token === "token-one" ? answer.promise : Response.json({ status: "sent" });
      yield* test.change(waiting(A, 5));
      yield* test.next(phone);
      const renewed = { ...phone, input: { ...phone.input, token: Redacted.make("token-new") } };
      yield* push.register(sessionId, renewed.input);
      answer.resolve(Response.json({ status: "unregistered" }));
      const alert = yield* test.next(renewed);
      assert.equal(alert.body.kind, "alert");

      // Now the hub does not know the new token either, so the phone goes away.
      yield* test.next(renewed);
      test.hub.answers.next = () => Response.json({ status: "unregistered" });
      yield* test.change(shell(A, { updatedAt: at(9) }));
      yield* test.next(renewed);
      yield* TestClock.adjust("3 minutes");
      assert.deepEqual(yield* test.rest, []);
      assert.notInclude(test.secrets.text(), "token-new");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a phone that registers again while an old message gets its answer", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const phone = makePhone("one");
      const sessionId = yield* addPhone(test, push, phone);
      const answer = Promise.withResolvers<Response>();
      test.hub.answers.next = () => answer.promise;
      yield* test.change(waiting(A, 5));
      yield* test.next(phone);
      yield* push.unregister(sessionId);
      yield* push.register(sessionId, phone.input);
      test.hub.answers.next = () => Response.json({ status: "sent" });
      answer.resolve(Response.json({ status: "unregistered" }));
      yield* TestClock.adjust("2 seconds");
      assert.include(test.secrets.text(), "token-one");
    }).pipe(Effect.scoped),
  );

  it.effect("stops after a refused secret until the hub settings change", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const phone = makePhone("one");
      yield* addPhone(test, push, phone);
      test.hub.answers.next = () => new Response(null, { status: 401 });
      yield* test.change(waiting(A, 5));
      yield* test.next(phone);
      yield* TestClock.adjust("20 minutes");
      yield* test.change(waiting(B, 6));
      yield* TestClock.adjust("20 minutes");
      assert.deepEqual(yield* test.rest, []);

      // The hub takes the connection of this PC again, but still refuses the alert.
      yield* test.hub.setSecret("secret-1");
      yield* TestClock.adjust("2 seconds");
      yield* test.next(phone);
      yield* TestClock.adjust("20 minutes");
      yield* test.rest;
      yield* TestClock.adjust("20 minutes");
      assert.deepEqual(yield* test.rest, []);

      test.hub.answers.next = () => Response.json({ status: "sent" });
      yield* test.hub.setSecret("secret-2");
      yield* TestClock.adjust("2 seconds");
      const { body, init } = yield* test.next(phone);
      assert.equal(body.kind, "alert");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer secret-2");
    }).pipe(Effect.scoped),
  );

  it.effect("does not repeat a message that the hub never accepts", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push } = yield* test.start;
      const phone = makePhone("one");
      yield* addPhone(test, push, phone);
      yield* Effect.forEach([307, 400, 403, 404, 413], (status, index) =>
        Effect.gen(function* () {
          test.hub.answers.next = () =>
            new Response(null, { status, headers: { location: "https://other.test/" } });
          yield* test.change(waiting(A, 5 + index, `request-${index}`));
          yield* test.next(phone);
          yield* TestClock.adjust("3 minutes");
          assert.deepEqual(yield* test.rest, [], `${status}`);
        }),
      );
    }).pipe(Effect.scoped),
  );
});

describe("hub alert privacy", () => {
  it.effect("puts no title, token, or key in a log or a trace, and leaves T3 Connect alone", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const { push, observe } = yield* test.start;
      const phone = makePhone("one");
      const sessionId = yield* addPhone(test, push, phone);
      const failures = [
        () => Promise.reject(new Error("token-one secret-1 https://hub.test/v1/push")),
        () => new Response("token-one Private title", { status: 500 }),
        () => new Response("<html>token-one</html>"),
        () => Response.json({ status: "sent" }),
      ];
      yield* Effect.forEach(failures, (failure, index) =>
        Effect.gen(function* () {
          test.hub.answers.next = failure;
          yield* test.change(waiting(A, 5 + index, `request-${index}`));
          yield* test.next(phone);
          yield* TestClock.adjust("20 seconds");
        }),
      );
      yield* observe(push.register(sessionId, phone.input));
      yield* push.unregister(sessionId);
      const seen = test.lines.join("\n");
      assert.include(seen, "The hub did not take an alert.");
      assert.include(seen, "ForkHubPush.register");
      [
        "Private",
        "token-one",
        "secret-1",
        "hub.test",
        "device-one",
        "user-one",
        phone.keys.publicKey,
        phone.keys.authSecret,
        "T3 Connect",
        "t3-hub.invalid",
      ].forEach((text) => assert.notInclude(seen, text));
      assert.isTrue([...test.secrets.names].every((name) => name.startsWith("fork-hub-")));
    }).pipe(Effect.scoped),
  );
});

describe("phone messages", () => {
  /** A PC with one thread and phones, after the first card of each phone. */
  const setupPhones = Effect.fnUntraced(function* (phones: ReadonlyArray<TestPhone>) {
    const test = yield* setup();
    const { push, observe } = yield* test.start;
    yield* test.change(shell(A, { status: "idle" }));
    const sessionIds = yield* Effect.forEach(phones, (phone) => addPhone(test, push, phone));
    yield* test.rest;
    return { test, push, observe, sessionIds };
  });

  it.effect("sends the title and the text to each phone, sealed, without a card", () =>
    Effect.gen(function* () {
      const [one, two] = [makePhone("one"), makePhone("two", { liveActivitiesEnabled: false })];
      const { test, push } = yield* setupPhones([one, two]);
      const sent = yield* push.notify(A, { title: "Release", message: 'Done.\nSee "A"' });
      assert.deepEqual(sent, { sent: 2, phones: 2 });
      const messages = [yield* test.next(one), yield* test.next(two)];
      messages.forEach(({ body, clear }, index) => {
        assert.deepEqual(Object.keys(body).sort(), ["kind", "package", "sealed", "token", "v"]);
        assert.equal(body.kind, "alert");
        const { alert_id, user_hash, source, ...rest } = clear;
        assert.match(alert_id!, /^[\w-]{22}$/);
        assert.match(user_hash!, /^[0-9a-f]{64}$/);
        assert.deepEqual(rest, {
          t3_kind: "agent_activity",
          device_id: ["device-one", "device-two"][index]!,
          updated_at: String(at(0).epochMilliseconds),
          alert_title: "Release",
          alert_body: 'Done.\nSee "A"',
          alert_path: `/threads/${source}/${A}`,
        });
      });
      yield* TestClock.adjust("3 minutes");
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("uses the title of the thread, and the path of its other alerts", () =>
    Effect.gen(function* () {
      const phone = makePhone("one");
      const { test, push } = yield* setupPhones([phone]);
      const odd = ThreadId.make("mcp:1/a b");
      yield* test.change(waiting(odd, 5));
      const alert = yield* test.next(phone);
      yield* push.notify(odd, { message: "Text" });
      const { clear } = yield* test.next(phone);
      assert.equal(clear.alert_title, `Private title ${odd}`);
      assert.equal(clear.alert_path, alert.clear.alert_path);
      assert.equal(clear.source, alert.clear.source);
      assert.equal(clear.user_hash, alert.clear.user_hash);
    }).pipe(Effect.scoped),
  );

  it.effect("gives two messages different ids", () =>
    Effect.gen(function* () {
      const phone = makePhone("one");
      const { test, push } = yield* setupPhones([phone]);
      yield* push.notify(A, { message: "Same" });
      yield* push.notify(A, { message: "Same" });
      const [one, two] = [yield* test.next(phone), yield* test.next(phone)];
      assert.notEqual(one.clear.alert_id, two.clear.alert_id);
    }).pipe(Effect.scoped),
  );

  it.effect("says why no phone can get it: no hub, no phone, or an ended session", () =>
    Effect.gen(function* () {
      const quiet = makePhone("quiet", { notificationsEnabled: false });
      const { test, push, sessionIds } = yield* setupPhones([]);
      assert.equal(yield* reasonOf(push.notify(A, { message: "Text" })), "no-phone");
      yield* addPhone(test, push, quiet);
      yield* test.rest;
      assert.equal(yield* reasonOf(push.notify(A, { message: "Text" })), "no-phone");
      assert.deepEqual(sessionIds, []);

      const ended = yield* addPhone(test, push, makePhone("one"));
      yield* test.rest;
      yield* test.sessions.revoke(ended);
      assert.equal(yield* reasonOf(push.notify(A, { message: "Text" })), "no-phone");

      yield* addPhone(test, push, makePhone("two"));
      yield* test.rest;
      yield* test.hub.setSecret(null);
      assert.equal(yield* reasonOf(push.notify(A, { message: "Text" })), "no-hub");
      assert.deepEqual(yield* test.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("sends 5 messages in 10 minutes for each thread, and counts only sent ones", () =>
    Effect.gen(function* () {
      const phone = makePhone("one");
      const { test, push } = yield* setupPhones([phone]);
      const notify = (threadId: ThreadId) => push.notify(threadId, { message: "Text" });
      test.hub.answers.next = () => new Response(null, { status: 400 });
      yield* Effect.forEach(Array.from({ length: 6 }), () => Effect.flip(notify(A)));
      test.hub.answers.next = () => Response.json({ status: "sent" });
      yield* test.rest;

      yield* notify(A);
      yield* TestClock.adjust("5 minutes");
      yield* Effect.forEach(Array.from({ length: 4 }), () => notify(A));
      assert.equal(yield* reasonOf(notify(A)), "limit");
      assert.equal(yield* reasonOf(notify(A)), "limit");
      assert.equal((yield* test.rest).length, 5);
      yield* notify(B);
      // The first message is 10 minutes old. The two refused ones took no place.
      yield* TestClock.adjust("5 minutes");
      yield* notify(A);
      assert.equal(yield* reasonOf(notify(A)), "limit");
    }).pipe(Effect.scoped),
  );

  it.effect("repeats once after a temporary failure, with the same id", () =>
    Effect.gen(function* () {
      const [one, two] = [makePhone("one"), makePhone("two")];
      const { test, push } = yield* setupPhones([one, two]);
      const answers = [502, 200, 200];
      test.hub.answers.next = (token) =>
        token === "token-one" && answers.shift() === 502
          ? new Response(null, { status: 502 })
          : Response.json({ status: "sent" });
      const result = yield* Effect.forkChild(push.notify(A, { message: "Text" }));
      const first = yield* test.next(one);
      yield* test.next(two);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* Fiber.join(result), { sent: 2, phones: 2 });
      assert.equal((yield* test.next(one)).clear.alert_id, first.clear.alert_id);
      assert.deepEqual(yield* test.rest, []);

      test.hub.answers.next = () => new Response(null, { status: 503 });
      const failed = yield* Effect.forkChild(reasonOf(push.notify(A, { message: "Text" })));
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Fiber.join(failed), "not-sent");
      yield* TestClock.adjust("20 minutes");
      assert.equal((yield* test.rest).length, 4);
    }).pipe(Effect.scoped),
  );

  it.effect("sends no repeat to a session that ended, or after a refused secret", () =>
    Effect.gen(function* () {
      const phone = makePhone("one");
      const { test, push, sessionIds } = yield* setupPhones([phone]);
      test.hub.answers.next = () => new Response(null, { status: 503 });
      const result = yield* Effect.forkChild(reasonOf(push.notify(A, { message: "Text" })));
      yield* test.next(phone);
      yield* test.sessions.revoke(sessionIds[0]!);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Fiber.join(result), "no-phone");

      const other = makePhone("two");
      test.hub.answers.next = () => Response.json({ status: "sent" });
      yield* addPhone(test, push, other);
      yield* test.rest;
      test.hub.answers.next = () => new Response(null, { status: 401 });
      const refused = yield* Effect.forkChild(reasonOf(push.notify(A, { message: "Text" })));
      yield* TestClock.adjust("1 second");
      assert.equal(yield* Fiber.join(refused), "not-sent");
      assert.deepEqual(yield* test.rest, ["alert token-two"]);
    }).pipe(Effect.scoped),
  );

  it.effect("removes a phone that Firebase does not know", () =>
    Effect.gen(function* () {
      const [one, two] = [makePhone("one"), makePhone("two")];
      const { test, push } = yield* setupPhones([one, two]);
      test.hub.answers.next = (token) =>
        Response.json({ status: token === "token-one" ? "unregistered" : "sent" });
      assert.deepEqual(yield* push.notify(A, { message: "Text" }), { sent: 1, phones: 1 });
      yield* test.rest;
      yield* push.notify(A, { message: "Text" });
      assert.deepEqual(yield* test.rest, ["alert token-two"]);
      assert.notInclude(test.secrets.text(), "token-one");
    }).pipe(Effect.scoped),
  );

  it.effect("puts no text in a log, a trace, or an error", () =>
    Effect.gen(function* () {
      const phone = makePhone("one");
      const { test, push, observe } = yield* setupPhones([phone]);
      const answers = [
        () => Promise.reject(new Error("Private text")),
        () => new Response("Private text", { status: 500 }),
        () => new Response("Private text", { status: 400 }),
        () => Response.json({ status: "sent" }),
      ];
      const results = yield* Effect.forEach(answers, (answer) =>
        Effect.gen(function* () {
          test.hub.answers.next = answer;
          const result = yield* push
            .notify(A, { title: "Private head", message: "Private text" })
            .pipe(observe, Effect.exit, Effect.forkChild);
          yield* TestClock.adjust("10 seconds");
          return JSON.stringify(yield* Fiber.join(result));
        }),
      );
      const seen = [...test.lines, ...results].join("\n");
      assert.include(seen, "ForkHubPush.notify");
      assert.include(seen, "not-sent");
      ["Private", "token-one", "secret-1", "device-one"].forEach((text) =>
        assert.notInclude(seen, text),
      );
      assert.notInclude(test.secrets.text(), "Private text");
    }).pipe(Effect.scoped),
  );
});
