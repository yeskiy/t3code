import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  FORK_HISTORY_EDIT_RPCS,
  FORK_HISTORY_EDIT_WS_METHODS,
  ForkHistoryEditError,
  ForkHistoryOp,
  ForkHistorySaveInput,
  ForkHistoryStatus,
} from "./forkHistoryEdit.ts";

const decodeStatus = Schema.decodeUnknownSync(ForkHistoryStatus);

describe("forkHistoryEdit contract", () => {
  it("decodes the three operations", () => {
    const decode = Schema.decodeUnknownSync(ForkHistoryOp);
    expect(decode({ kind: "delete", ids: ["a", "b"] })).toEqual({
      kind: "delete",
      ids: ["a", "b"],
    });
    expect(decode({ kind: "editText", id: "a", block: 0, text: "x" }).kind).toBe("editText");
    expect(decode({ kind: "trimOutput", id: "a", head: 2000, tail: 2000 }).kind).toBe("trimOutput");
  });

  it("refuses an empty delete and a negative trim", () => {
    const decode = Schema.decodeUnknownOption(ForkHistoryOp);
    expect(decode({ kind: "delete", ids: [] })._tag).toBe("None");
    expect(decode({ kind: "trimOutput", id: "a", head: -1, tail: 0 })._tag).toBe("None");
  });

  it("caps the op count at 5,000", () => {
    const ops = Array.from({ length: 5_001 }, () => ({ kind: "delete", ids: ["a"] }));
    const decode = Schema.decodeUnknownOption(ForkHistorySaveInput);
    expect(decode({ threadId: "t", token: "k", baseKey: "b", ops })._tag).toBe("None");
    expect(decode({ threadId: "t", token: "k", baseKey: "b", ops: ops.slice(1) })._tag).toBe(
      "Some",
    );
  });

  it("names every method under fork.historyEdit", () => {
    expect(
      Object.values(FORK_HISTORY_EDIT_WS_METHODS).every((m) => m.startsWith("fork.historyEdit.")),
    ).toBe(true);
  });

  it("defines one RPC for each method", () => {
    expect(FORK_HISTORY_EDIT_RPCS.map((rpc) => rpc._tag).toSorted()).toEqual(
      Object.values(FORK_HISTORY_EDIT_WS_METHODS).toSorted(),
    );
  });

  it("decodes a blocked status with its reasons", () => {
    const status = decodeStatus({
      state: "blocked",
      providerLabel: "Claude",
      reasons: [{ code: "background", detail: "Background work is running: 1 shell." }],
    });
    expect(status.state).toBe("blocked");
  });

  it("uses the detail as the error message", () => {
    expect(new ForkHistoryEditError({ code: "stale", detail: "Reload." }).message).toBe("Reload.");
  });
});
