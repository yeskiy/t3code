import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayAgentAwarenessPreferences,
} from "@t3tools/contracts/relay";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";

import { MAX_CLEAR_BYTES } from "./hubSeal.ts";
import {
  androidActivityData,
  androidAlertForAggregate,
  androidAlertForState,
  androidRecipientData,
  fitFcmData,
  isExpiredAgentActivityState,
  makeAggregateState,
} from "./t3AlertRules.ts";

/** What one phone shows after the last message that it got. */
export interface PhoneState {
  readonly baseline: RelayAgentActivityAggregateState | null;
  readonly delivered: boolean;
}

export interface Delivery {
  readonly kind: "alert" | "activity";
  readonly data: Readonly<Record<string, string>>;
}

/** `fitFcmData` cuts to this size, so padding makes it cut to `MAX_CLEAR_BYTES`. */
const T3_FIT_BYTES = 3_800;
/** The first app version that needs no clear account id. */
export const HASHED_USER_VERSION = "2.4.0";
const DROPPABLE_LINES = [4, 3, 2, 1].map((index) => `activity_line_${index}`);

const sizeOf = (data: Readonly<Record<string, string>>) => Buffer.byteLength(JSON.stringify(data));

const without = (data: Record<string, string>, key: string) =>
  Object.fromEntries(Object.entries(data).filter(([name]) => name !== key));

export const fitClearText = (data: Readonly<Record<string, string>>): Record<string, string> => {
  const pad = "x".repeat(T3_FIT_BYTES - MAX_CLEAR_BYTES);
  return DROPPABLE_LINES.reduce(
    (fitted, line) => (sizeOf(fitted) > MAX_CLEAR_BYTES ? without(fitted, line) : fitted),
    without(fitFcmData({ ...data, pad }), "pad"),
  );
};

/** The rules of `FcmDeliveries.process` in T3's relay, for a phone that is always linked. */
export function decideDelivery(input: {
  readonly rows: ReadonlyArray<RelayAgentActivityState>;
  readonly changed: RelayAgentActivityState | null;
  readonly replay: boolean;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly phone: PhoneState;
  readonly recipient: {
    readonly deviceId: string;
    readonly userId: string;
    readonly source: string;
  };
  readonly nowMs: number;
}): { readonly delivery: Delivery | null; readonly next: PhoneState } {
  const { changed, nowMs, phone, preferences, recipient } = input;
  const nothing = { delivery: null, next: phone };
  const aggregate = preferences.liveActivitiesEnabled
    ? makeAggregateState({
        activeStates: input.rows.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        terminalState: null,
        nowMs,
      })
    : null;
  // After a cleared card, each thread counts as new. One message then alerts for all of them.
  const previous = phone.baseline ?? (phone.delivered && aggregate ? { activities: [] } : null);
  const current = input.rows.some(
    (row) =>
      changed !== null &&
      row.environmentId === changed.environmentId &&
      row.threadId === changed.threadId &&
      row.phase === changed.phase &&
      row.updatedAt === changed.updatedAt,
  );
  if (changed && preferences.notificationsEnabled && !previous && !current) return nothing;
  const alert = (() => {
    if (!changed || !preferences.notificationsEnabled) return null;
    if (previous && aggregate)
      return androidAlertForAggregate({
        previousAggregate: previous,
        nextAggregate: aggregate,
        preferences,
        nowMs,
      });
    return current && !isExpiredAgentActivityState(changed, nowMs)
      ? androidAlertForState(changed, preferences, nowMs)
      : null;
  })();
  if (!aggregate && !alert && !previous && changed) return nothing;
  // A removed thread updates the card, but it must not use up the alert of another thread.
  const acknowledged = changed !== null || input.replay || aggregate === null;
  return {
    delivery: {
      kind: alert ? "alert" : "activity",
      data: fitClearText({
        t3_kind: "agent_activity",
        ...androidRecipientData(recipient.userId, recipient.deviceId, HASHED_USER_VERSION),
        updated_at: String(nowMs),
        ...androidActivityData(aggregate),
        ...alert,
        ...(alert ? { alert_id: hashTelemetryId(alert.alert_id) } : {}),
        source: recipient.source,
      }),
    },
    next: acknowledged ? { baseline: aggregate, delivered: true } : phone,
  };
}
