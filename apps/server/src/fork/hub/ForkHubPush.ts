import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { AuthSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ForkHubError, type ForkHubPushRegisterInput } from "@t3tools/contracts/forkHub";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import type { AgentAwarenessRelay } from "../../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ForkHub from "./ForkHub.ts";
import { decideDelivery } from "./hubAlerts.ts";
import { HubMessageError, makeMessageLimit, messageData } from "./hubMessage.ts";
import { type AcceptActivity, startHubPublisher } from "./hubPublisher.ts";
import {
  makePushStore,
  MAX_REGISTRATIONS,
  type PhoneMemory,
  type Registration,
} from "./hubRegistrations.ts";
import { sealForPhone } from "./hubSeal.ts";
import { sendToHub, type SendOutcome } from "./hubSend.ts";
import {
  isExpiredAgentActivityState,
  isTerminalPhase,
  TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS,
} from "./t3AlertRules.ts";

/** Waits of 1, 2, 4, 8, and 16 seconds. After them, the next change sends the card. */
const CARD_RETRY = { schedule: Schedule.exponential("1 second"), times: 5 };

/** The wait before the one repeat of a message. */
const MESSAGE_RETRY_WAIT = "1 second";
const DEFAULT_MESSAGE_TITLE = "T3 Code";

interface Phone {
  registration: Registration;
  memory: PhoneMemory;
  /** The app expects the present card. */
  wantsCard: boolean;
  /** One message at a time, so each decision sees the result of the message before it. */
  readonly turn: Semaphore.Semaphore;
}

interface Running {
  readonly scope: Scope.Closeable;
  readonly publisher: AgentAwarenessRelay["Service"];
  readonly cards: FiberMap.FiberMap<AuthSessionId>;
}

type Uplink = NonNullable<Effect.Success<ForkHub.ForkHub["Service"]["uplink"]>>;

export class ForkHubPush extends Context.Service<
  ForkHubPush,
  {
    /** Adds or changes the phone of the calling session. It gets the present card. */
    readonly register: (
      sessionId: AuthSessionId,
      input: ForkHubPushRegisterInput,
    ) => Effect.Effect<void, ForkHubError>;
    readonly unregister: (sessionId: AuthSessionId) => Effect.Effect<void, ForkHubError>;
    /** Shows a text of a thread on each phone with alerts. It never sends the text later. */
    readonly notify: (
      threadId: ThreadId,
      input: { readonly message: string; readonly title?: string },
    ) => Effect.Effect<{ readonly sent: number; readonly phones: number }, HubMessageError>;
  }
>()("t3/fork/hub/ForkHubPush") {}

const takenOf = (state: RelayAgentActivityState | null) =>
  state === null
    ? { event: "", text: "" }
    : { event: `${state.phase} ${state.updatedAt}`, text: hashTelemetryId(JSON.stringify(state)) };

const isWaiting = (state: RelayAgentActivityState) =>
  state.phase === "waiting_for_approval" || state.phase === "waiting_for_input";

/** The random ids of an app installation. The hub does not know them. */
const isSamePhone = (a: Registration, b: ForkHubPushRegisterInput) =>
  a.deviceId === b.deviceId &&
  a.userId === b.userId &&
  Redacted.value(a.token) === Redacted.value(b.token);

const keyOf = ({ hubUrl, secret }: Uplink) => `${hubUrl} ${Redacted.value(secret)}`;

/** Turns each failure into false. The cause can hold alert text, so the log names only the fact. */
const neverFails = <E, R>(effect: Effect.Effect<boolean, E, R>) =>
  effect.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
      return Effect.as(
        Cause.hasDies(cause)
          ? Effect.logError("A hub alert stopped with an unexpected error.")
          : Effect.void,
        false,
      );
    }),
  );

const make = Effect.gen(function* () {
  const hub = yield* ForkHub.ForkHub;
  const sessions = yield* SessionStore.SessionStore;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const random = yield* SecureRandom.SecureRandom;
  const fetch = yield* FetchHttpClient.Fetch;
  const store = makePushStore(yield* ServerSecretStore.ServerSecretStore);
  const serviceScope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);
  const progressLock = yield* Semaphore.make(1);
  const changes = yield* Queue.sliding<void>(1);
  const phones = new Map<AuthSessionId, Phone>();
  const rows = new Map<ThreadId, RelayAgentActivityState>();
  /** The threads that each phone got since the publisher started. */
  const seen = new Set<ThreadId>();
  /** A wait of the last run keeps its first time, because the phone knows an alert by its time. */
  const waitTimes = new Map<ThreadId, { readonly from: string; readonly to: string }>();
  const saved = yield* store.load;
  const progress = yield* store.loadProgress;
  const messageLimit = makeMessageLimit();
  const live: {
    running: Running | undefined;
    /** The hub and the secret that got the answer 401. Only another value starts the alerts. */
    refused: string | undefined;
    lastStatus: number | null | "ok";
  } = { running: undefined, refused: undefined, lastStatus: "ok" };
  const collapse =
    saved?.collapse ?? Buffer.from(yield* random.randomBytes(16)).toString("base64url");

  const addPhone = (registration: Registration, memory: PhoneMemory) =>
    Effect.map(Semaphore.make(1), (turn) => {
      phones.set(registration.sessionId, { registration, memory, wantsCard: false, turn });
    });
  const NEW_MEMORY: PhoneMemory = { baseline: null, delivered: false, taken: {} };
  yield* Effect.forEach(saved?.phones ?? [], (registration) =>
    addPhone(registration, progress?.phones[registration.sessionId] ?? NEW_MEMORY),
  );
  progress?.rows.forEach((row) => rows.set(row.threadId, row));

  const isRegistered = (phone: Phone) => phones.get(phone.registration.sessionId) === phone;
  const changed = Queue.offer(changes, undefined).pipe(Effect.asVoid);

  const savePhones = (registrations: ReadonlyArray<Registration>) =>
    store.save({ collapse, phones: registrations });
  const registrations = () => [...phones.values()].map(({ registration }) => registration);

  const saveProgress = Effect.suspend(() =>
    store.saveProgress({
      rows: [...rows.values()],
      phones: Object.fromEntries([...phones].map(([id, { memory }]) => [id, memory])),
    }),
  ).pipe(
    progressLock.withPermit,
    Effect.catch(() => Effect.logWarning("The progress of the hub alerts was not saved.")),
  );

  /** Removes a phone from memory first, so a failed write cannot keep its alerts alive. */
  const removePhones = Effect.fnUntraced(function* (ids: ReadonlyArray<AuthSessionId>) {
    const found = ids.filter((id) => phones.delete(id));
    if (found.length === 0) return;
    yield* changed;
    yield* savePhones(registrations());
  });

  /** The sessions that may get alerts now. The database also knows a revocation by another process. */
  const allowedSessions = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    return new Set(
      (yield* sessions.listActive()).flatMap(({ sessionId, scopes, expiresAt }) =>
        scopes.includes(AuthOrchestrationReadScope) && expiresAt.epochMilliseconds > now
          ? [sessionId]
          : [],
      ),
    );
  }).pipe(
    // oxlint-disable-next-line t3code/require-error-cause -- This error reaches the client.
    Effect.mapError(() => new ForkHubError({ reason: "storage" })),
  );

  const dropEndedSessions = Effect.gen(function* () {
    if (phones.size === 0) return;
    const allowed = yield* allowedSessions;
    yield* removePhones([...phones.keys()].filter((id) => !allowed.has(id))).pipe(
      Effect.catch(() => Effect.logWarning("The list of phones with alerts was not saved.")),
    );
  });

  const dropOldRows = (now: number) =>
    rows.forEach((row, threadId) => {
      const old = isTerminalPhase(row)
        ? !(now - Date.parse(row.updatedAt) <= TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS)
        : isExpiredAgentActivityState(row, now);
      if (old) rows.delete(threadId);
    });

  const reportStatus = (outcome: SendOutcome, status: number | null) =>
    Effect.suspend(() => {
      const now = outcome === "sent" || outcome === "unregistered" ? "ok" : status;
      if (live.lastStatus === now) return Effect.void;
      live.lastStatus = now;
      return now === "ok"
        ? Effect.logInfo("The hub takes alerts again.")
        : Effect.logWarning("The hub did not take an alert.", { status });
    });

  const send = Effect.fnUntraced(function* (
    { token, publicKey, authSecret, package: app }: Registration,
    delivery: NonNullable<ReturnType<typeof decideDelivery>["delivery"]>,
  ) {
    const uplink = yield* hub.uplink;
    if (uplink === null || keyOf(uplink) === live.refused) return "retry" as const;
    const sealed = yield* Effect.try({
      try: () =>
        sealForPhone({
          data: delivery.data,
          publicKey,
          authSecret: Redacted.value(authSecret),
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (sealed === null) return "dropped" as const;
    const { outcome, status } = yield* sendToHub({
      ...uplink,
      token,
      package: app,
      kind: delivery.kind,
      collapse,
      sealed,
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    yield* reportStatus(outcome, status);
    if (outcome !== "refused") return outcome;
    live.refused = keyOf(uplink);
    yield* changed;
    return "retry" as const;
  });

  /** Removes a phone that Firebase does not know. False when a new token came in the meantime. */
  const removeUnregistered = Effect.fnUntraced(function* (phone: Phone, used: Registration) {
    if (phone.registration.token !== used.token) return false;
    yield* removePhones([phone.registration.sessionId]).pipe(lock.withPermit, Effect.ignore);
    return true;
  });

  /** Gives one change, or the present card for null. False asks for a repeat. */
  const deliver = Effect.fnUntraced(
    function* (
      phone: Phone,
      change: {
        readonly threadId: ThreadId;
        readonly state: RelayAgentActivityState | null;
      } | null,
    ) {
      if (!isRegistered(phone)) return true;
      const { registration, memory } = phone;
      const { preferences } = registration;
      const next = change && takenOf(change.state);
      const last = change && memory.taken[change.threadId];
      if (next && last?.text === next.text && last.event === next.event) return true;
      // Without the card, a phone shows only the event, so another title changes nothing.
      if (next?.event && last?.event === next.event && !preferences.liveActivitiesEnabled)
        return true;
      const take = (state: Pick<PhoneMemory, "baseline" | "delivered">) => {
        phone.memory = {
          ...state,
          taken: change && next ? { ...memory.taken, [change.threadId]: next } : memory.taken,
        };
        return true;
      };
      const decided = decideDelivery({
        rows: [...rows.values()],
        changed: change?.state ?? null,
        replay: change === null,
        preferences,
        phone: memory,
        recipient: { ...registration, source: yield* environment.getEnvironmentId },
        nowMs: yield* Clock.currentTimeMillis,
      });
      if (decided.delivery === null) return take(decided.next);
      const outcome = yield* send(registration, decided.delivery);
      // The session can end while the message is on its way.
      if (!isRegistered(phone)) return true;
      if (outcome === "retry") return false;
      if (outcome === "dropped") return take(memory);
      if (outcome === "sent") return take(decided.next);
      return yield* removeUnregistered(phone, registration);
    },
    (effect, phone) => phone.turn.withPermit(effect),
  );

  const keepWaitTime = (threadId: ThreadId, state: RelayAgentActivityState | null) => {
    const before = rows.get(threadId);
    if (state === null || !isWaiting(state)) {
      waitTimes.delete(threadId);
      return state;
    }
    if (!seen.has(threadId) && before?.phase === state.phase && !waitTimes.has(threadId))
      waitTimes.set(threadId, { from: state.updatedAt, to: before.updatedAt });
    const time = waitTimes.get(threadId);
    return time?.from === state.updatedAt ? { ...state, updatedAt: time.to } : state;
  };

  /** Forgets threads without a row. The current thread stays, so a repeat skips finished phones. */
  const forgetThreads = (current: ThreadId) =>
    phones.forEach((phone) => {
      phone.memory = {
        ...phone.memory,
        taken: Object.fromEntries(
          Object.entries(phone.memory.taken).filter(
            ([threadId]) => threadId === current || rows.has(threadId as ThreadId),
          ),
        ),
      };
    });

  const accept: AcceptActivity = Effect.fn("ForkHubPush.accept")(function* (threadId, received) {
    yield* dropEndedSessions.pipe(lock.withPermit);
    dropOldRows(yield* Clock.currentTimeMillis);
    const state = keepWaitTime(threadId, received);
    if (state === null) rows.delete(threadId);
    else rows.set(threadId, state);
    forgetThreads(threadId);
    const results = yield* Effect.forEach(
      [...phones.values()],
      (phone) => deliver(phone, { threadId, state }),
      { concurrency: "unbounded" },
    );
    yield* saveProgress;
    const done = results.every(Boolean);
    if (done) seen.add(threadId);
    return done;
  }, neverFails);

  /** Sends the changes that the phone missed, then the card. The card alone would hide them. */
  const bringUpToDate = Effect.fnUntraced(function* (phone: Phone) {
    yield* dropEndedSessions.pipe(lock.withPermit);
    const missed = yield* Effect.forEach([...rows], ([threadId, state]) =>
      deliver(phone, { threadId, state }),
    );
    const done = missed.every(Boolean) && (yield* deliver(phone, null));
    yield* saveProgress;
    return done;
  });

  const stopPublisher = Effect.suspend(() => {
    const { running } = live;
    live.running = undefined;
    return running ? Scope.close(running.scope, Exit.void) : Effect.void;
  });

  const startPublisher = Effect.gen(function* () {
    seen.clear();
    waitTimes.clear();
    const scope = yield* Scope.fork(serviceScope);
    live.running = yield* Effect.gen(function* () {
      const cards = yield* FiberMap.make<AuthSessionId>();
      const publisher = yield* startHubPublisher(
        { threads, projects },
        { accept, knownThreads: () => [...rows.keys()] },
      );
      return { scope, publisher, cards };
    }).pipe(
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    return live.running;
  });

  /** The publisher runs only while a phone is registered and the hub is on. */
  const reconcile = Effect.gen(function* () {
    yield* dropEndedSessions.pipe(lock.withPermit);
    const uplink = yield* hub.uplink;
    if (phones.size === 0 || uplink === null || keyOf(uplink) === live.refused) {
      yield* stopPublisher;
      if (phones.size > 0 || rows.size === 0) return;
      rows.clear();
      return yield* saveProgress;
    }
    const { publisher, cards } = live.running ?? (yield* startPublisher);
    const waiting = [...phones].filter(([, phone]) => phone.wantsCard);
    if (waiting.length === 0) return;
    yield* Effect.forEach(waiting, ([sessionId, phone]) => {
      phone.wantsCard = false;
      return FiberMap.run(
        cards,
        sessionId,
        bringUpToDate(phone).pipe(
          Effect.filterOrFail(Boolean, () => null),
          Effect.retry(CARD_RETRY),
          neverFails,
        ),
      );
    });
    yield* publisher.requestCatchUp();
  });

  const watch = <A>(stream: Stream.Stream<A>) =>
    stream.pipe(
      Stream.runForEach(() => changed),
      Effect.forkScoped({ startImmediately: true }),
    );
  yield* watch(
    Stream.tap(hub.status, ({ phase }) =>
      // A connection proves that the hub knows the secret of this PC again.
      Effect.sync(() => {
        if (phase === "connected") live.refused = undefined;
      }),
    ),
  );
  yield* watch(Stream.filter(sessions.streamChanges, ({ type }) => type === "clientRemoved"));
  yield* forkParked(
    Queue.take(changes).pipe(
      Effect.andThen(reconcile),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : // The cause can hold a token, so the log names only the fact.
            Effect.logError("The hub alerts stopped. They start again in one minute.").pipe(
              Effect.andThen(Effect.sleep("1 minute")),
              Effect.andThen(changed),
            ),
      ),
      Effect.forever,
    ),
  );

  const register: ForkHubPush["Service"]["register"] = Effect.fn("ForkHubPush.register")(
    function* (sessionId, input) {
      if (!(yield* allowedSessions).has(sessionId))
        return yield* new ForkHubError({ reason: "permissions" });
      yield* Effect.try({
        try: () =>
          sealForPhone({
            data: {},
            publicKey: input.publicKey,
            authSecret: Redacted.value(input.authSecret),
          }),
        catch: () => new ForkHubError({ reason: "registration" }),
      });
      yield* dropEndedSessions;
      const registration: Registration = { ...input, sessionId };
      // A phone that pairs again has a new session. Only its own random ids can replace the old one.
      const before = [...phones].find(
        ([id, phone]) => id !== sessionId && isSamePhone(phone.registration, input),
      );
      const phone = phones.get(sessionId) ?? before?.[1];
      const others = registrations().filter(
        ({ sessionId: id }) => id !== sessionId && id !== before?.[0],
      );
      if (others.length >= MAX_REGISTRATIONS)
        return yield* new ForkHubError({ reason: "registration" });
      yield* savePhones([...others, registration]);
      if (before) phones.delete(before[0]);
      if (phone && phone.registration.deviceId === input.deviceId) {
        phone.registration = registration;
        phones.set(sessionId, phone);
      } else {
        // A new phone gets the present state as a card, without an alert for each old event.
        const taken = Object.fromEntries(
          [...rows].map(([threadId, state]) => [threadId, takenOf(state)]),
        );
        yield* addPhone(registration, { ...NEW_MEMORY, taken });
      }
      phones.get(sessionId)!.wantsCard = true;
      yield* changed;
    },
    lock.withPermit,
    Effect.uninterruptible,
  );

  const unregister: ForkHubPush["Service"]["unregister"] = Effect.fn("ForkHubPush.unregister")(
    function* (sessionId) {
      yield* removePhones([sessionId]);
    },
    lock.withPermit,
    Effect.uninterruptible,
  );

  /** Sends a message to one phone, if its session may still get it. */
  const sendMessage = Effect.fnUntraced(function* (
    phone: Phone,
    message: Omit<Parameters<typeof messageData>[0], "recipient">,
  ): Effect.fn.Return<SendOutcome, ForkHubError> {
    yield* dropEndedSessions.pipe(lock.withPermit);
    if (!isRegistered(phone)) return "unregistered";
    const { registration } = phone;
    const outcome = yield* send(registration, {
      kind: "alert",
      data: messageData({
        ...message,
        recipient: { ...registration, source: yield* environment.getEnvironmentId },
      }),
    });
    if (outcome !== "unregistered" || !isRegistered(phone)) return outcome;
    return (yield* removeUnregistered(phone, registration)) ? outcome : "retry";
  });

  const notify: ForkHubPush["Service"]["notify"] = Effect.fn("ForkHubPush.notify")(
    function* (threadId, input) {
      if ((yield* hub.uplink) === null) return yield* new HubMessageError({ reason: "no-hub" });
      const targets = [...phones.values()].filter(
        ({ registration }) => registration.preferences.notificationsEnabled,
      );
      if (targets.length === 0) return yield* new HubMessageError({ reason: "no-phone" });
      const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
      const nowMs = yield* Clock.currentTimeMillis;
      const message = {
        threadId,
        nowMs,
        message: input.message,
        title: input.title ?? (shell?.title.trim() || DEFAULT_MESSAGE_TITLE),
        // The phone shows an id once, so the repeat uses the same one.
        alertId: Buffer.from(yield* random.randomBytes(16)).toString("base64url"),
      };
      const free = messageLimit.take(threadId, nowMs);
      if (free === null) return yield* new HubMessageError({ reason: "limit" });
      return yield* Effect.forEach(
        targets,
        (phone) =>
          sendMessage(phone, message).pipe(
            Effect.filterOrElse(
              (outcome) => outcome !== "retry",
              () =>
                Effect.sleep(MESSAGE_RETRY_WAIT).pipe(Effect.andThen(sendMessage(phone, message))),
            ),
          ),
        { concurrency: "unbounded" },
      ).pipe(
        Effect.flatMap((outcomes) => {
          const reached = outcomes.filter((outcome) => outcome !== "unregistered");
          const sent = reached.filter((outcome) => outcome === "sent").length;
          return sent > 0
            ? Effect.succeed({ sent, phones: reached.length })
            : Effect.fail(
                new HubMessageError({ reason: reached.length > 0 ? "not-sent" : "no-phone" }),
              );
        }),
        Effect.onError(() => Effect.sync(free)),
      );
    },
    Effect.catchTags({
      ForkHubError: () => Effect.fail(new HubMessageError({ reason: "not-sent" })),
    }),
    Effect.catchDefect(() =>
      // The defect can hold the text, so the log names only the fact.
      Effect.logError("A phone message stopped with an unexpected error.").pipe(
        Effect.andThen(Effect.fail(new HubMessageError({ reason: "not-sent" }))),
      ),
    ),
  );

  return ForkHubPush.of({ register, unregister, notify });
});

export const layer = Layer.effect(ForkHubPush, make);
