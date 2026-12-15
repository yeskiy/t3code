import { describe, expect, it } from "@effect/vitest";

import { FIXTURE_LINES, FIXTURE_TEXT, handoffFixtureText } from "./fixtures.ts";
import { lineText, parseJsonl, serializeJsonl } from "./jsonl.ts";
import { conversationKey } from "./key.ts";
import {
  activeLeaf,
  activePath,
  blocks,
  buildUnits,
  byUuid,
  entries,
  hasBlock,
  resumePoint,
} from "./model.ts";
import { applyOp, applyOps, OpError, tryApply } from "./ops.ts";
import { serializeCopy } from "./serialize.ts";
import { validate } from "./validate.ts";

describe("transcript core", () => {
  it("round-trips untouched text byte for byte", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    expect(serializeJsonl(t0)).toBe(FIXTURE_TEXT);
    expect(entries(t0)).toHaveLength(FIXTURE_LINES.length);
    expect(activeLeaf(t0)).toBe("a4");
    expect(lineText(t0.lines[1]!)).toBe(FIXTURE_TEXT.split("\n")[1]);
  });

  it("groups units like the old editor", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    expect(buildUnits(t0).map((u) => [u.kind, u.key])).toEqual([
      ["user", "u1"],
      ["assistant", "a1"],
      ["tool", "a2"],
      ["assistant", "a3"],
      ["user", "u2"],
      ["assistant", "a4"],
    ]);
    const a2 = byUuid(t0).get("a2");
    expect(a2).toBeDefined();
    expect(blocks(a2!)).toHaveLength(1);
    expect(hasBlock(a2!, "tool_use")).toBe(true);
    expect(hasBlock(a2!, "text")).toBe(false);
  });

  it("edits user and assistant text and keeps other lines raw", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    const t = applyOps(t0, [
      { kind: "editUserText", uuid: "u1", block: null, text: "ONE" },
      { kind: "editAssistantText", uuid: "a1", block: 0, text: "REPLY" },
    ]);
    const out = serializeJsonl(t).split("\n");
    expect(out[1]).toContain('"ONE"');
    expect(out[3]).toContain('"REPLY"');
    expect(out[2]).toBe(FIXTURE_TEXT.split("\n")[2]);
    expect(validate(t0, t).errors).toEqual([]);
  });

  it("deletes a tool unit with its result and relinks the chain", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    const t = applyOps(t0, [{ kind: "deleteUnit", unit: "a2" }]);
    expect(activePath(t).map((e) => e.uuid)).toEqual(["u1", "a1t", "a1", "a3", "u2", "a4"]);
    expect(validate(t0, t).errors).toEqual([]);
  });

  it("deletes multiple units in one operation", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    const t = applyOp(t0, { kind: "deleteUnits", units: ["a2", "a3"] });
    expect(buildUnits(t).map((u) => u.key)).toEqual(["u1", "a1", "u2", "a4"]);
    expect(validate(t0, t).errors).toEqual([]);
  });

  it("edits system content and refuses to edit a locked compact boundary", () => {
    const text = [
      JSON.stringify({
        type: "system",
        subtype: "compact_boundary",
        uuid: "c1",
        parentUuid: null,
        content: "boundary",
        sessionId: "s-1",
      }),
      JSON.stringify({
        type: "system",
        uuid: "s1",
        parentUuid: "c1",
        content: "old note",
        sessionId: "s-1",
      }),
      JSON.stringify({ type: "last-prompt", leafUuid: "s1", lastPrompt: "", sessionId: "s-1" }),
    ].join("\n");
    const t = parseJsonl(`${text}\n`);
    const edited = applyOp(t, { kind: "editSystemContent", uuid: "s1", content: "new note" });
    expect(byUuid(edited).get("s1")?.content).toBe("new note");
    expect(() => applyOp(t, { kind: "editSystemContent", uuid: "c1", content: "changed" })).toThrow(
      OpError,
    );
  });

  it("refuses to edit a locked or missing target", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    expect(
      tryApply(t0, [{ kind: "editUserText", uuid: "nope", block: null, text: "x" }]),
    ).toMatchObject({ ok: false, index: 0 });
  });

  it("ignores exit-time lines in the conversation key", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    const withCost = parseJsonl(`${FIXTURE_TEXT}{"type":"cost","total":1}\n`);
    expect(conversationKey(withCost)).toBe(conversationKey(t0));
  });

  it("validates broken chains, thinking changes, and tool pairing", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    const modifiedThinking = parseJsonl(FIXTURE_TEXT.replace('"thinking":"hm"', '"thinking":"x"'));
    expect(validate(t0, modifiedThinking).errors.map((i) => i.code)).toContain("thinking-modified");

    const missingLeaf = parseJsonl(FIXTURE_TEXT.replace('"leafUuid":"a4"', '"leafUuid":"ghost"'));
    expect(validate(t0, missingLeaf).errors.map((i) => i.code)).toContain("missing-leaf");

    const orphanResult = parseJsonl(
      FIXTURE_TEXT.replace('"tool_use_id":"toolu_1"', '"tool_use_id":"other"'),
    );
    expect(validate(t0, orphanResult).errors.map((i) => i.code)).toContain("orphan-tool-result");
    expect(validate(t0, orphanResult).errors.map((i) => i.code)).toContain("unanswered-tool-use");
  });

  it("flags a child whose parent the edit removed", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    const orphan = parseJsonl(FIXTURE_TEXT.replace('"parentUuid":"a3"', '"parentUuid":"gone"'));
    expect(validate(t0, orphan).errors.map((i) => i.code)).toContain("children-reparented");
  });

  it("rewrites sessionId fields when serializing a copy", () => {
    const t0 = parseJsonl(FIXTURE_TEXT);
    const copied = serializeCopy(t0, "s-2");
    expect(copied).toContain('"sessionId":"s-2"');
    expect(copied).not.toContain('"sessionId":"s-1"');
    expect(copied.split("\n")[0]).toBe(FIXTURE_TEXT.split("\n")[0]);
  });
});

describe("conversation safety", () => {
  const plain = () => parseJsonl(handoffFixtureText("I stopped it."));
  const codes = (issues: ReadonlyArray<{ code: string }>) => issues.map((issue) => issue.code);

  it("refuses the serein save that leaves only hook attachments", () => {
    const t0 = plain();
    const t = applyOps(t0, [{ kind: "deleteUnits", units: ["h1", "n1", "m1", "i1"] }]);
    expect(activeLeaf(t)).toBe("h0b");
    expect(codes(validate(t0, t).errors)).toEqual(["no-conversation"]);
    expect(resumePoint(t)).toBeNull();
  });

  it("refuses an edit that ends the conversation on a system entry", () => {
    const t0 = plain();
    const t = applyOps(t0, [{ kind: "deleteUnits", units: ["m1", "i1"] }]);
    expect(codes(validate(t0, t).errors)).toEqual(["leaf-not-message"]);
  });

  it("keeps a file that already ended on a system entry as a warning", () => {
    const t0 = applyOps(plain(), [{ kind: "deleteUnits", units: ["m1", "i1"] }]);
    const t = applyOps(t0, [{ kind: "editUserText", uuid: "h1", block: null, text: "Go on." }]);
    expect(validate(t0, t).errors).toEqual([]);
    expect(codes(validate(t0, t).warnings)).toEqual(["leaf-not-message"]);
  });

  it("accepts attachments after the last user message and resumes at that message", () => {
    const t0 = plain();
    const t = applyOps(t0, [{ kind: "deleteUnits", units: ["n1", "m1", "i1"] }]);
    expect(activeLeaf(t)).toBe("h1p");
    expect(validate(t0, t).errors).toEqual([]);
    expect(resumePoint(t)).toBe("h1");
    expect(resumePoint(t0)).toBe("i1");
  });

  it("locks the handoff prompt that starts a recovered session", () => {
    const t0 = parseJsonl(handoffFixtureText());
    expect(buildUnits(t0).map((u) => [u.key, u.kind, u.locked, u.handoff])).toEqual([
      ["h0", "preamble", true, false],
      ["h1", "user", true, true],
      ["n1", "system", false, false],
      ["m1", "user", false, false],
      ["i1", "user", false, false],
    ]);
    expect(() => applyOp(t0, { kind: "deleteUnit", unit: "h1" })).toThrow("The unit is locked.");
    expect(() => applyOp(t0, { kind: "editUserText", uuid: "h1", block: null, text: "x" })).toThrow(
      "The unit is locked.",
    );
    expect(buildUnits(plain()).find((u) => u.key === "h1")?.locked).toBe(false);
  });
});
