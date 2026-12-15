import {
  type ForkHistoryEntry,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const historyEntry = (overrides: Partial<ForkHistoryEntry> & { readonly id: string }) =>
  ({
    kind: "user",
    turn: 0,
    time: null,
    text: overrides.id,
    textChars: overrides.id.length,
    textBlocks: [{ index: 0, chars: overrides.id.length }],
    tool: null,
    deleteGroup: overrides.id,
    can: { delete: true, editText: true, trim: false },
    lock: null,
    t3ItemIds: [],
    ...overrides,
  }) satisfies ForkHistoryEntry;

export const AT = DateTime.makeUnsafe("2026-12-15T10:00:00.000Z");
export const THREAD_ID = ThreadId.make("thread:history-edit");
const TEST_INSTANCE = ProviderInstanceId.make("testJsonl");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread:history-edit");
const RUN_ID = RunId.make("run:history-edit:1");

export const appThread = (): OrchestrationV2AppThread => ({
  id: THREAD_ID,
  projectId: ProjectId.make("project:history-edit"),
  title: "History edit",
  createdBy: "user",
  creationSource: "web",
  providerInstanceId: TEST_INSTANCE,
  modelSelection: { instanceId: TEST_INSTANCE, model: "test-model" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdAt: AT,
  updatedAt: AT,
  archivedAt: null,
  deletedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastVisitedAt: null,
});

export const providerThread = (nativeId: string): OrchestrationV2ProviderThread => ({
  id: PROVIDER_THREAD_ID,
  driver: ProviderDriverKind.make("testJsonl"),
  providerInstanceId: TEST_INSTANCE,
  providerSessionId: null,
  appThreadId: THREAD_ID,
  ownerNodeId: null,
  nativeThreadRef: { driver: ProviderDriverKind.make("testJsonl"), nativeId, strength: "strong" },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  contextUsage: null,
  nativeMetadata: null,
  goal: null,
  createdAt: AT,
  updatedAt: AT,
});

const itemBase = (id: string, ordinal: number) => ({
  id: TurnItemId.make(id),
  threadId: THREAD_ID,
  runId: RUN_ID,
  nodeId: null,
  providerThreadId: PROVIDER_THREAD_ID,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

export const userItem = (id: string, ordinal: number, text: string): OrchestrationV2TurnItem => ({
  ...itemBase(id, ordinal),
  type: "user_message",
  createdBy: "user",
  creationSource: "web",
  messageId: MessageId.make(`msg:${id}`),
  inputIntent: "turn_start",
  text,
  attachments: [],
});

export const assistantItem = (
  id: string,
  ordinal: number,
  text: string,
): OrchestrationV2TurnItem => ({
  ...itemBase(id, ordinal),
  type: "assistant_message",
  messageId: MessageId.make(`msg:${id}`),
  text,
  streaming: false,
});

export const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
): OrchestrationV2ConversationMessage => ({
  createdBy: role === "user" ? "user" : "agent",
  creationSource: role === "user" ? "web" : "provider",
  id: MessageId.make(`msg:${id}`),
  threadId: THREAD_ID,
  runId: RUN_ID,
  nodeId: null,
  role,
  text,
  attachments: [],
  streaming: false,
  createdAt: AT,
  updatedAt: AT,
});

export const run = (status: OrchestrationV2Run["status"]): OrchestrationV2Run => ({
  id: RUN_ID,
  threadId: THREAD_ID,
  ordinal: 1,
  providerInstanceId: TEST_INSTANCE,
  modelSelection: { instanceId: TEST_INSTANCE, model: "test-model" },
  providerThreadId: PROVIDER_THREAD_ID,
  userMessageId: MessageId.make("msg:u1"),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  queuePosition: null,
  requestedAt: AT,
  startedAt: AT,
  completedAt: status === "running" ? null : AT,
  checkpointId: null,
  contextHandoffId: null,
});
