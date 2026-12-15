import { describe, expect, it } from "@effect/vitest";

import { historyEntry } from "../testFixtures.ts";
import { expandDeleteGroups, trimText } from "./entries.ts";

describe("trimText", () => {
  it("keeps the head and the tail around one marker line", () => {
    expect(trimText("a".repeat(10_000), 100, 100)).toBe(
      `${"a".repeat(100)}\n[T3 trimmed 9,800 characters]\n${"a".repeat(100)}`,
    );
  });

  it("keeps a short text unchanged", () => {
    expect(trimText("short", 100, 100)).toBe("short");
  });

  it("keeps only the head when the tail is zero", () => {
    expect(trimText("abcdef", 2, 0)).toBe("ab\n[T3 trimmed 4 characters]\n");
  });
});

describe("expandDeleteGroups", () => {
  it("adds every entry of the same delete group", () => {
    const entries = [
      historyEntry({ id: "a", deleteGroup: "g1" }),
      historyEntry({ id: "b", deleteGroup: "g1", kind: "reasoning" }),
      historyEntry({ id: "c", deleteGroup: "g2" }),
    ];
    expect([...expandDeleteGroups(entries, ["a"])].toSorted()).toEqual(["a", "b"]);
  });
});
