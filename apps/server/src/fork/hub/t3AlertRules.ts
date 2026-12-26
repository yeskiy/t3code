import { notificationForActivity } from "../../../../../infra/relay/src/agentActivity/agentActivityPayloads.ts";
import {
  alertForActivityRows,
  attentionTransitionRows,
  shouldAlertForActivity,
  terminalTransitionRows,
} from "../../../../../infra/relay/src/agentActivity/agentActivityAlerts.ts";
import { statusForPhase } from "../../../../../infra/relay/src/agentActivity/agentActivityAggregate.ts";
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayAgentAwarenessPreferences,
} from "@t3tools/contracts/relay";

// These files of T3's relay import only contracts and shared code, so the bundle stays small.
export {
  makeAggregateState,
  TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS,
} from "../../../../../infra/relay/src/agentActivity/agentActivityAggregate.ts";
export {
  isExpiredAgentActivityState,
  isTerminalPhase,
} from "../../../../../infra/relay/src/agentActivity/agentActivityPayloads.ts";
export {
  androidActivityData,
  androidRecipientData,
  fitFcmData,
} from "../../../../../infra/relay/src/agentActivity/fcmPayloads.ts";

// The two functions below are copies from `FcmDeliveries.ts`, which loads the database library.

export function androidAlertForState(
  state: RelayAgentActivityState,
  preferences: RelayAgentAwarenessPreferences,
  nowMs: number,
) {
  if (!shouldAlertForActivity({ ...state, preferences, nowMs })) return null;
  const notification = notificationForActivity({ ...state, status: statusForPhase(state.phase) });
  return {
    alert_id: JSON.stringify([state.environmentId, state.threadId, state.phase, state.updatedAt]),
    alert_group: JSON.stringify([state.environmentId, state.threadId]),
    alert_title: notification.title,
    alert_body: notification.body,
    alert_path: notification.deepLink,
  };
}

export function androidAlertForAggregate(input: {
  readonly previousAggregate: Pick<RelayAgentActivityAggregateState, "activities">;
  readonly nextAggregate: RelayAgentActivityAggregateState;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly nowMs: number;
}) {
  if (!input.preferences.notificationsEnabled) return null;
  const attention = attentionTransitionRows(input);
  const activities =
    attention.length > 0
      ? attention
      : terminalTransitionRows({ ...input, includeUnobserved: true });
  const first = activities[0];
  const alert = alertForActivityRows(activities);
  if (!first || !alert) return null;
  if (activities.length === 1) {
    const notification = notificationForActivity(first);
    return {
      alert_id: JSON.stringify([first.environmentId, first.threadId, first.phase, first.updatedAt]),
      alert_group: JSON.stringify([first.environmentId, first.threadId]),
      alert_title: notification.title,
      alert_body: notification.body,
      alert_path: notification.deepLink,
    };
  }
  return {
    // The sorted ids stay the same across retries and row orders, so the phone shows one alert.
    alert_id: JSON.stringify(
      activities
        .map((row) => [row.environmentId, row.threadId, row.phase, row.updatedAt])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    ),
    alert_title: alert.title,
    alert_body: alert.body,
    // The overview is the target, so one visible thread does not hide the alerts of the others.
    alert_path: "/",
  };
}
