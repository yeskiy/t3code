import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
  ProviderDriverKind,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { FIXTURE_TEXT, handoffFixtureText } from "./core/fixtures.ts";
import { parseJsonl } from "./core/jsonl.ts";
import { applyOp, applyOps } from "./core/ops.ts";
import { claudePatch, remapCursor, remirror } from "./projectionMirror.ts";

const THREAD_ID = ThreadId.make("thread:main");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread:claude-1");
const RUN_1 = RunId.make("run:1");
const RUN_2 = RunId.make("run:2");
const AT = DateTime.makeUnsafe("2026-11-25T10:00:00.000Z");
const NOW = DateTime.makeUnsafe("2026-11-25T11:00:00.000Z");

type BaseOverrides = {
  readonly id: TurnItemId;
  readonly threadId?: ThreadId;
  readonly runId?: RunId | null;
  readonly nativeId?: string | null;
  readonly ordinal: number;
};

const baseFields = (o: BaseOverrides) => ({
  id: o.id,
  threadId: o.threadId ?? THREAD_ID,
  runId: o.runId === undefined ? RUN_1 : o.runId,
  nodeId: null,
  providerThreadId: PROVIDER_THREAD_ID,
  providerTurnId: null,
  nativeItemRef:
    o.nativeId === undefined || o.nativeId === null
      ? null
      : {
          driver: ProviderDriverKind.make("claudeAgent"),
          nativeId: o.nativeId,
          strength: "strong" as const,
        },
  parentItemId: null,
  ordinal: o.ordinal,
  status: "completed" as const,
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

const makeMessage = (input: {
  readonly id: MessageId;
  readonly threadId?: ThreadId;
  readonly runId: RunId | null;
  readonly role: "user" | "assistant";
  readonly text: string;
}): OrchestrationV2ConversationMessage => ({
  createdBy: input.role === "user" ? "user" : "agent",
  creationSource: input.role === "user" ? "web" : "provider",
  id: input.id,
  threadId: input.threadId ?? THREAD_ID,
  runId: input.runId,
  nodeId: null,
  role: input.role,
  text: input.text,
  attachments: [],
  streaming: false,
  createdAt: AT,
  updatedAt: AT,
});

const fixtureState = () => {
  const messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [
    makeMessage({ id: MessageId.make("msg:u1"), runId: RUN_1, role: "user", text: "one" }),
    makeMessage({
      id: MessageId.make("msg:a1"),
      runId: RUN_1,
      role: "assistant",
      text: "reply one",
    }),
    makeMessage({ id: MessageId.make("msg:a3"), runId: RUN_1, role: "assistant", text: "done" }),
    makeMessage({ id: MessageId.make("msg:u2"), runId: RUN_2, role: "user", text: "two" }),
    makeMessage({
      id: MessageId.make("msg:a4"),
      runId: RUN_2,
      role: "assistant",
      text: "reply two",
    }),
  ];

  const items: ReadonlyArray<OrchestrationV2TurnItem> = [
    {
      ...baseFields({ id: TurnItemId.make("item:u1"), runId: RUN_1, ordinal: 1_000_001 }),
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("msg:u1"),
      inputIntent: "turn_start",
      text: "one",
      attachments: [],
    },
    {
      ...baseFields({
        id: TurnItemId.make("item:a1t"),
        runId: RUN_1,
        nativeId: "a1t:thinking:0",
        ordinal: 1_000_002,
      }),
      type: "reasoning",
      text: "hm",
      streaming: false,
    },
    {
      ...baseFields({
        id: TurnItemId.make("item:a1"),
        runId: RUN_1,
        nativeId: "a1",
        ordinal: 1_000_003,
      }),
      type: "assistant_message",
      messageId: MessageId.make("msg:a1"),
      text: "reply one",
      streaming: false,
    },
    {
      ...baseFields({
        id: TurnItemId.make("item:tool1"),
        runId: RUN_1,
        nativeId: "toolu_1",
        ordinal: 1_000_004,
      }),
      type: "command_execution",
      input: "ls",
    },
    {
      ...baseFields({
        id: TurnItemId.make("item:a3"),
        runId: RUN_1,
        nativeId: "a3",
        ordinal: 1_000_005,
      }),
      type: "assistant_message",
      messageId: MessageId.make("msg:a3"),
      text: "done",
      streaming: false,
    },
    {
      ...baseFields({ id: TurnItemId.make("item:u2"), runId: RUN_2, ordinal: 2_000_001 }),
      type: "user_message",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("msg:u2"),
      inputIntent: "turn_start",
      text: "two",
      attachments: [],
    },
    {
      ...baseFields({
        id: TurnItemId.make("item:a4"),
        runId: RUN_2,
        nativeId: "a4",
        ordinal: 2_000_002,
      }),
      type: "assistant_message",
      messageId: MessageId.make("msg:a4"),
      text: "reply two",
      streaming: false,
    },
  ];

  return { base: parseJsonl(FIXTURE_TEXT), items, messages };
};

describe("projectionMirror", () => {
  it("builds a patch that hides deleted items, updates edited text, and moves the head", () => {
    const { base, items } = fixtureState();
    const edited = applyOps(base, [
      { kind: "editAssistantText", uuid: "a1", block: 0, text: "EDITED" },
      { kind: "deleteUnit", unit: "a3" },
    ]);
    const patch = claudePatch({
      base,
      edited,
      items,
      providerTurns: [],
      providerThreadId: PROVIDER_THREAD_ID,
      threadId: THREAD_ID,
      now: NOW,
    });
    expect(patch.hiddenItemIds).toEqual(["item:a3"]);
    expect(patch.shownItemIds).toEqual([]);
    expect(patch.textUpdates).toEqual([{ itemId: "item:a1", text: "EDITED" }]);
    expect(patch.headRef).toBe("a4");
  });

  it("remirror restores text and unhides items of a restored transcript", () => {
    const { base, items, messages } = fixtureState();
    const edited = items.map((item) =>
      item.id === "item:a3"
        ? { ...item, forkTranscriptHidden: true as const }
        : item.id === "item:a1" && item.type === "assistant_message"
          ? { ...item, text: "EDITED" }
          : item,
    );
    const restored = remirror({
      transcript: base,
      items: edited,
      messages,
      threadId: THREAD_ID,
      now: NOW,
    });
    const after = new Map(restored.items.map((item) => [item.id, item] as const));
    expect(after.get(TurnItemId.make("item:a3"))?.forkTranscriptHidden).toBeUndefined();
    const a1 = after.get(TurnItemId.make("item:a1"));
    expect(a1 !== undefined && "text" in a1 ? a1.text : null).toBe("reply one");
    expect(restored.unmappedUnits).toBe(0);
  });

  it("remirror hides the reasoning item of a deleted assistant message", () => {
    const { base, items, messages } = fixtureState();
    const withoutA1 = applyOp(base, { kind: "deleteUnit", unit: "a1" });
    const restored = remirror({
      transcript: withoutA1,
      items,
      messages,
      threadId: THREAD_ID,
      now: NOW,
    });
    expect(
      restored.items.filter((item) => item.forkTranscriptHidden === true).map((item) => item.id),
    ).toEqual([TurnItemId.make("item:a1t"), TurnItemId.make("item:a1")]);
  });

  it("remaps deleted cursors to their nearest surviving ancestor on the edited path", () => {
    const base = parseJsonl(FIXTURE_TEXT);
    const withoutA3 = applyOp(base, { kind: "deleteUnit", unit: "a3" });
    expect(remapCursor({ edited: withoutA3, base, cursor: "a3" })).toBe("r1");
    expect(remapCursor({ edited: withoutA3, base, cursor: "a4" })).toBe("a4");

    const withoutA2A3 = applyOps(base, [
      { kind: "deleteUnit", unit: "a3" },
      { kind: "deleteUnit", unit: "a2" },
    ]);
    expect(remapCursor({ edited: withoutA2A3, base, cursor: "a3" })).toBe("a1");

    const withoutAllBeforeU2 = applyOp(base, {
      kind: "deleteUnits",
      units: ["u1", "a1", "a2", "a3"],
    });
    expect(remapCursor({ edited: withoutAllBeforeU2, base, cursor: "a3" })).toBeNull();
    expect(remapCursor({ edited: withoutA3, base, cursor: "unknown-uuid" })).toBeNull();
  });

  it("remaps a deleted cursor past attachments to the nearest user or assistant message", () => {
    const base = parseJsonl(handoffFixtureText("I stopped it."));
    const edited = applyOp(base, { kind: "deleteUnits", units: ["n1", "m1", "i1"] });
    expect(remapCursor({ edited, base, cursor: "i1" })).toBe("h1");
  });
});
