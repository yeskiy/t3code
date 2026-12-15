import { describe, expect, it } from "@effect/vitest";

import { decideGate } from "./gate.ts";

describe("decideGate", () => {
  it.each([
    [false, "message.dispatch", "web", "pass"],
    [true, "message.dispatch", "web", "refuse"],
    [true, "message.dispatch", "mobile", "refuse"],
    [true, "message.dispatch", "mcp", "hold"],
    [true, "message.dispatch", "server", "hold"],
    [true, "message.dispatch", "provider", "hold"],
    [true, "queue.resume", undefined, "refuse"],
    [true, "queued-run.start", undefined, "refuse"],
    [true, "queued-message.promote-to-steer", undefined, "refuse"],
    [true, "prepared-run.retry", undefined, "refuse"],
    [true, "run.output.submit", undefined, "refuse"],
    [true, "thread.guest-message.submit", undefined, "refuse"],
    [true, "runtime-request.respond", undefined, "refuse"],
    [true, "thread.stop", undefined, "pass"],
    [true, "thread.visit", undefined, "pass"],
  ] as const)("locked=%s %s from %s -> %s", (locked, commandType, creationSource, expected) => {
    expect(decideGate({ locked, commandType, creationSource })).toBe(expected);
  });
});
