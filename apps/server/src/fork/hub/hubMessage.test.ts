import { describe, expect, it } from "vite-plus/test";

import { messageData } from "./hubMessage.ts";
import { MAX_CLEAR_BYTES } from "./hubSeal.ts";

const id = (length: number) => "x".repeat(length);
const dataOf = (title: string, message: string) =>
  messageData({
    alertId: id(22),
    // The longest ids that a registration can have.
    recipient: { userId: id(128), deviceId: id(128), source: id(36) },
    threadId: `mcp:${id(60)}`,
    title,
    message,
    nowMs: 1_800_000_000_000,
  });

describe("size of a phone message", () => {
  it("keeps the longest Ukrainian title and text as they are", () => {
    const [title, message] = ["ї".repeat(120), "ї".repeat(600)];
    expect(dataOf(title, message)).toMatchObject({ alert_title: title, alert_body: message });
  });

  it.each([
    ["2-byte", "ї"],
    ["3-byte", "€"],
    ["4-byte", "😀"],
    ["joined emoji", "👩‍👩‍👧‍👦"],
    ["mixed with 1 byte", "a😀"],
    ["quotes", '"'],
    ["line breaks", "\n!"],
    ["control characters", "\u0001"],
    ["quotes and 3-byte", '"€\\'],
    ["half of an emoji", "\ud83d"],
  ])("fits the largest text with %s on the phone", (_name, unit) => {
    const text = (length: number) => [...unit.repeat(length)].slice(0, length).join("");
    const [title, message] = [text(120), text(600)];
    const data = dataOf(title, message);
    expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThanOrEqual(MAX_CLEAR_BYTES);
    [[data.alert_title!, title, 120] as const, [data.alert_body!, message, 608] as const].forEach(
      ([shown, given, limit]) => {
        expect(shown.length).toBeLessThanOrEqual(limit);
        expect(shown.isWellFormed()).toBe(true);
        const whole = given.toWellFormed();
        if (shown === whole) return;
        expect(shown.endsWith("...")).toBe(true);
        const kept = shown.slice(0, -3);
        expect(kept.length).toBeGreaterThan(20);
        expect(whole.startsWith(kept)).toBe(true);
        // The cut is between two whole characters, also for an emoji of many parts.
        const starts = [...new Intl.Segmenter().segment(whole)].map(({ index }) => index);
        expect(starts).toContain(kept.length);
      },
    );
  });
});
