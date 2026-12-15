import type {
  EventId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";

import type { ProjectionPatch } from "./native/NativeHistoryAdapter.ts";

export interface PatchRecords {
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
}

export type EventDraft = (id: EventId) => OrchestrationV2DomainEvent;

const unhidden = (item: OrchestrationV2TurnItem): OrchestrationV2TurnItem => {
  const { forkTranscriptHidden: _hidden, ...rest } = item;
  return rest as OrchestrationV2TurnItem;
};

const withText = (item: OrchestrationV2TurnItem, text: string): OrchestrationV2TurnItem =>
  item.type === "user_message" || item.type === "assistant_message"
    ? { ...item, text }
    : item.type === "system_notice"
      ? { ...item, message: text }
      : item;

// Turns a patch into projection events for items of this thread. The caller adds the ids.
export const planProjectionEvents = (input: {
  readonly threadId: ThreadId;
  readonly patch: ProjectionPatch;
  readonly records: PatchRecords;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): ReadonlyArray<EventDraft> => {
  const { threadId, patch, records, providerThread, now } = input;
  const own = new Map(
    records.turnItems
      .filter((item) => item.threadId === threadId)
      .map((item) => [item.id as string, item] as const),
  );
  const hidden = new Set(patch.hiddenItemIds);
  const shown = new Set(patch.shownItemIds);
  const texts = new Map(patch.textUpdates.map((update) => [update.itemId, update.text] as const));
  const changedItems = [...own.values()].flatMap((item) => {
    const text = texts.get(item.id);
    const visible = shown.has(item.id) ? unhidden(item) : item;
    const next =
      hidden.has(item.id) && item.forkTranscriptHidden !== true
        ? { ...visible, forkTranscriptHidden: true as const }
        : text === undefined
          ? visible
          : withText(visible, text);
    return next === item ? [] : [{ ...next, updatedAt: now }];
  });
  const messagesById = new Map(records.messages.map((message) => [message.id, message] as const));
  const changedMessages = changedItems.flatMap((item) => {
    const text = texts.get(item.id);
    if (text === undefined || (item.type !== "user_message" && item.type !== "assistant_message")) {
      return [];
    }
    const message = messagesById.get(item.messageId);
    return message === undefined || message.threadId !== threadId || message.text === text
      ? []
      : [{ ...message, text, updatedAt: now }];
  });
  const threadChanged = patch.headRef !== undefined || patch.nativeThreadRef !== undefined;
  const nextProviderThread: OrchestrationV2ProviderThread = {
    ...providerThread,
    ...(patch.headRef === undefined
      ? {}
      : {
          nativeConversationHeadRef:
            patch.headRef === null
              ? null
              : { driver: providerThread.driver, nativeId: patch.headRef, strength: "weak" },
        }),
    ...(patch.nativeThreadRef === undefined
      ? {}
      : {
          nativeThreadRef: {
            driver: providerThread.driver,
            nativeId: patch.nativeThreadRef,
            strength: "strong",
          },
        }),
    updatedAt: now,
  };
  const remaps = new Map(
    patch.turnRefRemaps.map((remap) => [remap.providerTurnId, remap.nativeTurnRef] as const),
  );
  const changedTurns = records.providerTurns.flatMap((turn) => {
    if (turn.providerThreadId !== providerThread.id || !remaps.has(turn.id)) return [];
    const nativeId = remaps.get(turn.id) ?? null;
    return [
      {
        ...turn,
        nativeTurnRef:
          nativeId === null
            ? null
            : { driver: providerThread.driver, nativeId, strength: "strong" as const },
      },
    ];
  });
  return [
    ...changedMessages.map((message): EventDraft => (id) => ({
      id,
      type: "message.updated",
      threadId,
      ...(message.runId === null ? {} : { runId: message.runId }),
      occurredAt: now,
      payload: message,
    })),
    ...changedItems.map((item): EventDraft => (id) => ({
      id,
      type: "turn-item.updated",
      threadId,
      ...(item.runId === null ? {} : { runId: item.runId }),
      ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
      occurredAt: now,
      payload: item,
    })),
    ...(threadChanged
      ? [
          (id: EventId): OrchestrationV2DomainEvent => ({
            id,
            type: "provider-thread.updated",
            threadId,
            driver: providerThread.driver,
            providerInstanceId: providerThread.providerInstanceId,
            occurredAt: now,
            payload: nextProviderThread,
          }),
        ]
      : []),
    ...changedTurns.map((turn): EventDraft => (id) => ({
      id,
      type: "provider-turn.updated",
      threadId,
      nodeId: turn.nodeId,
      driver: providerThread.driver,
      providerInstanceId: providerThread.providerInstanceId,
      occurredAt: now,
      payload: turn,
    })),
  ];
};
