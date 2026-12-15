import { describe, expect, it } from "@effect/vitest";

import { expectedOf } from "../native/NativeHistoryAdapter.ts";
import { historyEntry } from "../testFixtures.ts";
import { commonChecks } from "./commonChecks.ts";

const codes = (
  before: Parameters<typeof commonChecks>[0],
  after: Parameters<typeof commonChecks>[0],
) => commonChecks(before, expectedOf(after)).map((issue) => issue.code);

describe("commonChecks", () => {
  it("passes an edit that keeps a conversation", () => {
    const before = [historyEntry({ id: "u" }), historyEntry({ id: "a", kind: "assistant" })];
    expect(codes(before, before.slice(0, 1))).toEqual([]);
  });

  it("refuses an edit that removes every message", () => {
    const before = [historyEntry({ id: "u" }), historyEntry({ id: "s", kind: "system" })];
    expect(codes(before, before.slice(1))).toContain("no-conversation");
  });

  it("refuses an edit that ends the history on a system entry", () => {
    const before = [
      historyEntry({ id: "u" }),
      historyEntry({ id: "s", kind: "system" }),
      historyEntry({ id: "a", kind: "assistant" }),
    ];
    expect(codes(before, before.slice(0, 2))).toEqual(["ends-on-non-message"]);
  });

  it("refuses a change to a locked entry", () => {
    const before = [
      historyEntry({ id: "old", lock: "beforeCompaction" }),
      historyEntry({ id: "u" }),
    ];
    expect(codes(before, before.slice(1))).toEqual(["locked-changed"]);
  });

  it("refuses an edit to empty text", () => {
    const before = [historyEntry({ id: "u" }), historyEntry({ id: "a", kind: "assistant" })];
    const after = [
      historyEntry({ id: "u" }),
      historyEntry({ id: "a", kind: "assistant", text: "", textChars: 0 }),
    ];
    expect(codes(before, after)).toEqual(["empty-text"]);
  });
});
