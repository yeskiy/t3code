import { EventId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import { EMPTY_PATCH } from "./native/NativeHistoryAdapter.ts";
import { planProjectionEvents } from "./projectionPatch.ts";
import { AT, assistantItem, message, providerThread, THREAD_ID, userItem } from "./testFixtures.ts";

const records = {
  turnItems: [userItem("u1", 1, "first"), assistantItem("a1", 2, "answer")],
  messages: [message("u1", "user", "first"), message("a1", "assistant", "answer")],
  providerTurns: [],
};

describe("planProjectionEvents", () => {
  it("hides one item and updates the text of another", () => {
    const events = planProjectionEvents({
      threadId: THREAD_ID,
      patch: {
        ...EMPTY_PATCH,
        hiddenItemIds: ["u1"],
        textUpdates: [{ itemId: "a1", text: "edited" }],
      },
      records,
      providerThread: providerThread("C:/history.jsonl"),
      now: AT,
    }).map((draft, n) => draft(EventId.make(`event:${n}`)));
    assert.deepStrictEqual(
      events.map((event) => event.type),
      ["message.updated", "turn-item.updated", "turn-item.updated"],
    );
    const hidden = events.find(
      (event) => event.type === "turn-item.updated" && event.payload.id === "u1",
    );
    assert.strictEqual(
      hidden?.type === "turn-item.updated" ? hidden.payload.forkTranscriptHidden : undefined,
      true,
    );
    const updated = events.find((event) => event.type === "message.updated");
    assert.strictEqual(updated?.type === "message.updated" ? updated.payload.text : "", "edited");
  });

  it("moves the head ref with one provider thread event", () => {
    const events = planProjectionEvents({
      threadId: THREAD_ID,
      patch: { ...EMPTY_PATCH, headRef: "leaf-1" },
      records,
      providerThread: providerThread("C:/history.jsonl"),
      now: AT,
    }).map((draft, n) => draft(EventId.make(`event:${n}`)));
    assert.strictEqual(events.length, 1);
    const [event] = events;
    assert.strictEqual(
      event?.type === "provider-thread.updated"
        ? event.payload.nativeConversationHeadRef?.nativeId
        : undefined,
      "leaf-1",
    );
  });
});
