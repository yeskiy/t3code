import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import type {
  RelayAgentActivityState,
  RelayAgentAwarenessPreferences,
} from "@t3tools/contracts/relay";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as AgentActivityRows from "../../agentActivity/AgentActivityRows.ts";
import * as FcmClient from "../../agentActivity/FcmClient.ts";
import * as FcmDeliveries from "../../agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "../../agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "../../agentActivity/LiveActivities.ts";
import * as RelayConfiguration from "../../Config.ts";
import * as RelayDb from "../../db.ts";
import * as EnvironmentLinks from "../../environments/EnvironmentLinks.ts";
import {
  decideDelivery,
  type Delivery,
  fitClearText,
  type PhoneState,
} from "../../../../../apps/server/src/fork/hub/hubAlerts.ts";
import { MAX_CLEAR_BYTES } from "../../../../../apps/server/src/fork/hub/hubSeal.ts";

const START = "2026-12-26T12:00:00.000Z";
const at = (seconds: number) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(START), { seconds }));
const ENVIRONMENT = EnvironmentId.make("env-pc");
const PHONE = { deviceId: "device-1", userId: "user-1", source: ENVIRONMENT };

const ALL_ON: RelayAgentAwarenessPreferences = {
  liveActivitiesEnabled: true,
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
};

const row = (
  thread: string,
  phase: RelayAgentActivityState["phase"],
  seconds: number,
  titles: { readonly thread?: string; readonly project?: string } = {},
): RelayAgentActivityState => ({
  environmentId: ENVIRONMENT,
  threadId: ThreadId.make(thread),
  projectTitle: titles.project ?? "Проєкт",
  threadTitle: titles.thread ?? `Thread ${thread}`,
  phase,
  headline: "Headline",
  modelTitle: "Model",
  updatedAt: at(seconds),
  deepLink: `/threads/${ENVIRONMENT}/${thread}`,
});

/** One message of a PC at a time. Without `set`, `remove`, or `replay`, only the time moves. */
interface Step {
  readonly at: number;
  readonly set?: RelayAgentActivityState;
  /** More threads that changed before the relay reads the first one. */
  readonly together?: ReadonlyArray<RelayAgentActivityState>;
  readonly remove?: string;
  readonly replay?: true;
}

interface Sent {
  readonly alert: boolean;
  readonly data: Readonly<Record<string, string>>;
}

/** The part of a service that `process` calls. Another call stops the test. */
const only = <Service extends object>(methods: Partial<Service>) => methods as Service;

/** Runs the steps through the real `FcmDeliveries` of T3's relay. */
const runT3 = Effect.fnUntraced(function* (
  steps: ReadonlyArray<Step>,
  preferences: RelayAgentAwarenessPreferences,
) {
  const rows = new Map<string, RelayAgentActivityState>();
  const sent: Sent[] = [];
  const device = {
    device_id: PHONE.deviceId,
    user_id: PHONE.userId,
    platform: "android",
    app_version: "2.4.0",
    bundle_id: "com.example.app",
    push_token: "token",
    preferences_json: JSON.stringify(preferences),
    last_aggregate_json: null as string | null,
    last_live_activity_delivery_at: null as string | null,
  };
  const relay = yield* FcmDeliveries.FcmDeliveries.pipe(
    Effect.provide(
      FcmDeliveries.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.succeed(
              RelayConfiguration.RelayConfiguration,
              only<RelayConfiguration.RelayConfiguration["Service"]>({
                fcmServiceAccount: Redacted.make("unused"),
              }),
            ),
            Layer.succeed(RelayDb.RelayDb, only<RelayDb.RelayDb["Service"]>({})),
            Layer.succeed(
              FcmDeliveryQueueSender.FcmDeliveryQueueSender,
              only<FcmDeliveryQueueSender.FcmDeliveryQueueSender["Service"]>({}),
            ),
            Layer.succeed(
              FcmClient.FcmClient,
              only<FcmClient.FcmClient["Service"]>({
                send: ({ alert, data }) =>
                  Effect.sync(() => {
                    sent.push({ alert, data });
                    return { unregistered: false };
                  }),
              }),
            ),
            Layer.succeed(
              LiveActivities.LiveActivities,
              only<LiveActivities.LiveActivities["Service"]>({
                listTargets: () =>
                  Effect.sync(() => [{ ...device } as unknown as LiveActivities.TargetRow]),
                markDelivery: ({ aggregate, deliveredAt }) =>
                  Effect.sync(() => {
                    device.last_aggregate_json = aggregate && JSON.stringify(aggregate);
                    device.last_live_activity_delivery_at = deliveredAt;
                  }),
              }),
            ),
            Layer.succeed(
              AgentActivityRows.AgentActivityRows,
              only<AgentActivityRows.AgentActivityRows["Service"]>({
                listForUser: () =>
                  Effect.sync(() =>
                    [...rows.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
                  ),
                getForUserThread: ({ threadId }) => Effect.sync(() => rows.get(threadId) ?? null),
              }),
            ),
            Layer.succeed(
              EnvironmentLinks.EnvironmentLinks,
              only<EnvironmentLinks.EnvironmentLinks["Service"]>({
                getForUser: () =>
                  Effect.succeed({
                    environmentPublicKey: "key",
                  } as EnvironmentLinks.RelayLinkedEnvironmentRecord),
                listDeliveryUsersForEnvironment: () =>
                  Effect.succeed([
                    {
                      userId: PHONE.userId,
                      notificationsEnabled: true,
                      liveActivitiesEnabled: true,
                    },
                  ]),
              }),
            ),
          ),
        ),
      ),
    ),
  );
  yield* Effect.forEach(steps, (step) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe(at(step.at)).epochMilliseconds);
      const states = applyStep(rows, step);
      yield* Effect.forEach(states, (state) =>
        relay.process({
          userId: PHONE.userId,
          deviceId: PHONE.deviceId,
          token: "token",
          state,
          queuedAt: DateTime.makeUnsafe(at(step.at)).epochMilliseconds,
          ...(step.replay ? { replay: true } : {}),
        }),
      );
    }),
  );
  return sent;
});

/** Changes the rows, and gives one job for each changed thread. */
const applyStep = (rows: Map<string, RelayAgentActivityState>, step: Step) => {
  if (step.remove) rows.delete(step.remove);
  const changed = [...(step.set ? [step.set] : []), ...(step.together ?? [])];
  changed.forEach((state) => rows.set(state.threadId, state));
  return changed.length > 0 ? changed : [null];
};

const runHub = (steps: ReadonlyArray<Step>, preferences: RelayAgentAwarenessPreferences) => {
  const rows = new Map<string, RelayAgentActivityState>();
  const phone: { state: PhoneState } = { state: { baseline: null, delivered: false } };
  return steps.flatMap((step) =>
    applyStep(rows, step).flatMap((changed): ReadonlyArray<Delivery> => {
      const { delivery, next } = decideDelivery({
        rows: [...rows.values()],
        changed,
        replay: step.replay === true,
        preferences,
        phone: phone.state,
        recipient: PHONE,
        nowMs: DateTime.makeUnsafe(at(step.at)).epochMilliseconds,
      });
      phone.state = next;
      return delivery ? [delivery] : [];
    }),
  );
};

const NO_CARD = { liveActivitiesEnabled: false };
const LIFE: ReadonlyArray<Step> = [
  { at: 0, set: row("a", "running", 0) },
  { at: 10, set: row("a", "waiting_for_approval", 10) },
  { at: 20, set: row("a", "running", 20) },
  { at: 30, set: row("a", "waiting_for_input", 30) },
  { at: 40, set: row("a", "running", 40) },
  { at: 50, set: row("a", "failed", 50) },
  { at: 60, set: row("a", "running", 60) },
  { at: 70, set: row("a", "completed", 70) },
];
const alerts = (count: number, titles: ReadonlyArray<string> = []) => ({ count, titles });

/** Each scene, with the number of alerts that it must give. */
const SCENES: Record<
  string,
  {
    readonly steps: ReadonlyArray<Step>;
    readonly off?: Partial<RelayAgentAwarenessPreferences>;
    readonly alerts: ReturnType<typeof alerts>;
  }
> = {
  running: {
    steps: [
      { at: 0, set: row("a", "starting", 0) },
      { at: 5, set: row("a", "running", 5) },
      { at: 245, set: row("a", "running", 245) },
    ],
    alerts: alerts(0),
  },
  "the life of a thread": { steps: LIFE, alerts: alerts(4) },
  "the life of a thread without the card": { steps: LIFE, off: NO_CARD, alerts: alerts(4) },
  approval: {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 5, set: row("a", "waiting_for_approval", 5) },
    ],
    alerts: alerts(1, ["Thread a"]),
  },
  "a second approval of the same thread": {
    steps: [
      { at: 0, set: row("a", "waiting_for_approval", 0) },
      { at: 5, set: row("a", "waiting_for_approval", 5) },
    ],
    alerts: alerts(1),
  },
  "a second approval without the card": {
    steps: [
      { at: 0, set: row("a", "waiting_for_approval", 0) },
      { at: 5, set: row("a", "waiting_for_approval", 5) },
    ],
    off: NO_CARD,
    alerts: alerts(2),
  },
  "a second thread that needs approval": {
    steps: [
      { at: 0, set: row("a", "waiting_for_approval", 0) },
      { at: 5, set: row("b", "waiting_for_approval", 5) },
    ],
    alerts: alerts(2, ["Thread a", "Thread b"]),
  },
  question: { steps: [{ at: 0, set: row("a", "waiting_for_input", 0) }], alerts: alerts(1) },
  "finished with the card": {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 5, set: row("a", "completed", 5) },
    ],
    alerts: alerts(1),
  },
  "finished without the card": {
    steps: [{ at: 5, set: row("a", "completed", 5) }],
    off: NO_CARD,
    alerts: alerts(1),
  },
  failed: {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 5, set: row("a", "failed", 5) },
    ],
    alerts: alerts(1),
  },
  "two threads that finish together": {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 1, set: row("b", "running", 1) },
      { at: 5, set: row("a", "completed", 5), together: [row("b", "completed", 4)] },
    ],
    alerts: alerts(1, ["2 agents finished"]),
  },
  "two threads that finish together without the card": {
    steps: [{ at: 5, set: row("a", "completed", 5), together: [row("b", "completed", 4)] }],
    off: NO_CARD,
    alerts: alerts(2),
  },
  "an old result": {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 200, set: row("a", "completed", 60) },
    ],
    alerts: alerts(0),
  },
  "no alerts": { steps: LIFE, off: { notificationsEnabled: false }, alerts: alerts(0) },
  "no approval alerts": { steps: LIFE, off: { notifyOnApproval: false }, alerts: alerts(3) },
  "no question alerts": { steps: LIFE, off: { notifyOnInput: false }, alerts: alerts(3) },
  "no alerts for a result": { steps: LIFE, off: { notifyOnCompletion: false }, alerts: alerts(3) },
  "no alerts for a failure": { steps: LIFE, off: { notifyOnFailure: false }, alerts: alerts(3) },
  "everything off": {
    steps: LIFE,
    off: { ...NO_CARD, notificationsEnabled: false },
    alerts: alerts(0),
  },
  "the last thread goes away": {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 5, remove: "a" },
      { at: 6, remove: "a" },
      { at: 10, set: row("a", "waiting_for_approval", 10) },
    ],
    alerts: alerts(1),
  },
  "a thread goes away while another one works": {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 1, set: row("b", "running", 1) },
      { at: 5, remove: "a" },
      { at: 9, set: row("b", "completed", 9) },
    ],
    alerts: alerts(1, ["Thread b"]),
  },
  "a phone that registers late": {
    steps: [
      { at: 0, replay: true },
      { at: 5, set: row("a", "waiting_for_approval", 5) },
      { at: 6, replay: true },
      { at: 9, set: row("a", "completed", 9) },
      { at: 10, replay: true },
    ],
    alerts: alerts(2),
  },
  "a row that is too old": {
    steps: [
      { at: 0, set: row("a", "running", 0) },
      { at: 3 * 3600, set: row("b", "waiting_for_input", 3 * 3600) },
      { at: 30 * 3600, set: row("c", "running", 30 * 3600) },
      { at: 30 * 3600 + 1, set: row("d", "waiting_for_approval", 0) },
    ],
    alerts: alerts(1),
  },
  "seven threads": {
    steps: [
      ...["a", "b", "c", "d", "e", "f"].map((id, index) => ({
        at: index,
        set: row(id, "running", index),
      })),
      { at: 10, set: row("g", "waiting_for_approval", 10) },
      { at: 11, set: row("a", "completed", 11) },
    ],
    alerts: alerts(1),
  },
};

describe("alert rules", () => {
  it.effect.each(Object.entries(SCENES))("match T3 Connect: %s", ([, scene]) =>
    Effect.gen(function* () {
      const preferences = { ...ALL_ON, ...scene.off };
      const hub = runHub(scene.steps, preferences);
      const t3 = yield* runT3(scene.steps, preferences);
      assert.deepEqual(
        hub.map(({ kind, data: { source, ...data } }) => {
          assert.equal(source, ENVIRONMENT);
          return { alert: kind === "alert", data };
        }),
        t3,
      );
      const titles = hub.flatMap(({ kind, data }) => (kind === "alert" ? [data.alert_title] : []));
      assert.equal(titles.length, scene.alerts.count);
      if (scene.alerts.titles.length > 0) assert.deepEqual(titles, [...scene.alerts.titles]);
    }),
  );

  it("never puts the clear user id in a message", () => {
    const sent = runHub(LIFE, ALL_ON);
    assert.isAbove(sent.length, 0);
    assert.notInclude(JSON.stringify(sent), PHONE.userId);
  });

  it("keeps the text of five long rows within the limit, with the alert whole", () => {
    const long = { thread: "Ж".repeat(120), project: "Щ".repeat(120) };
    const steps = ["a", "b", "c", "d", "e"].map((id, index) => ({
      at: index,
      set: row(id, "waiting_for_approval", index, long),
    }));
    const sent = runHub(steps, ALL_ON);
    assert.equal(sent.length, 5);
    sent.forEach(({ kind, data }) => {
      assert.equal(kind, "alert");
      assert.isAtMost(Buffer.byteLength(JSON.stringify(data)), MAX_CLEAR_BYTES);
      assert.match(data.alert_id ?? "", /^[a-f0-9]{64}$/);
      assert.match(data.alert_title ?? "", /^Ж/);
      assert.notProperty(data, "pad");
    });
  });

  it("drops lines of the card when shorter text is not enough", () => {
    const fitted = fitClearText({
      alert_path: "p".repeat(2_300),
      ...Object.fromEntries(
        [0, 1, 2, 3, 4].map((index) => [`activity_line_${index}`, `${index}\t${"x".repeat(120)}`]),
      ),
    });
    assert.isAtMost(Buffer.byteLength(JSON.stringify(fitted)), MAX_CLEAR_BYTES);
    assert.property(fitted, "activity_line_0");
    assert.equal(fitted.alert_path?.length, 2_300);
  });
});
