import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  recoverT3McpServer,
  t3McpInitStatus,
  type T3McpRecoveryQuery,
  type T3McpServerStatus,
} from "./t3McpRecovery.ts";

const SERVER = "t3-code";

const fakeQuery = (input: {
  readonly statuses: ReadonlyArray<T3McpServerStatus["status"]>;
  readonly reconnects?: ReadonlyArray<Error | undefined>;
  readonly error?: string;
}) => {
  const calls: Array<string> = [];
  const query: T3McpRecoveryQuery<Error> = {
    mcpServerStatus: Effect.sync(() => {
      const index = calls.filter((call) => call === "status").length;
      calls.push("status");
      const status = input.statuses[Math.min(index, input.statuses.length - 1)] ?? "failed";
      return [
        { name: "docs", status: "connected" },
        { name: SERVER, status, ...(input.error === undefined ? {} : { error: input.error }) },
      ];
    }),
    reconnectMcpServer: (server) =>
      Effect.suspend(() => {
        const index = calls.filter((call) => call.startsWith("reconnect")).length;
        calls.push(`reconnect:${server}`);
        const failure = input.reconnects?.[index];
        return failure === undefined ? Effect.void : Effect.fail(failure);
      }),
  };
  return { query, calls };
};

const runRecovery = (query: T3McpRecoveryQuery<Error>, initStatus: T3McpServerStatus["status"]) =>
  Effect.gen(function* () {
    const fiber = yield* recoverT3McpServer({ query, server: SERVER, initStatus }).pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust("60 seconds");
    return yield* Fiber.join(fiber);
  });

describe("fork T3 MCP recovery", () => {
  it("reads the T3 server status from the init server list", () => {
    assert.equal(
      t3McpInitStatus(
        [
          { name: "docs", status: "failed" },
          { name: SERVER, status: "pending" },
        ],
        SERVER,
      ),
      "pending",
    );
    assert.isUndefined(t3McpInitStatus([{ name: "docs", status: "failed" }], SERVER));
    assert.isUndefined(t3McpInitStatus(undefined, SERVER));
  });

  it.effect("does nothing for a server that init reports as connected", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({ statuses: ["connected"] });
      assert.deepEqual(yield* runRecovery(query, "connected"), { status: "connected" });
      assert.deepEqual(calls, []);
    }),
  );

  it.effect("leaves a failed server alone when Claude already reconnected it", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({ statuses: ["connected"] });
      assert.deepEqual(yield* runRecovery(query, "failed"), { status: "connected" });
      assert.deepEqual(calls, ["status"]);
    }),
  );

  it.effect("reconnects a failed server and confirms that it connected", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({ statuses: ["failed", "connected"] });
      assert.deepEqual(yield* runRecovery(query, "failed"), {
        status: "recovered",
        attempts: 1,
      });
      assert.deepEqual(calls, ["status", `reconnect:${SERVER}`, "status"]);
    }),
  );

  it.effect("tries the reconnect again after a transport failure, at most three times", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({
        statuses: ["failed", "failed", "connected"],
        reconnects: [new Error("connect ETIMEDOUT 127.0.0.1:3773"), undefined],
      });
      assert.deepEqual(yield* runRecovery(query, "failed"), {
        status: "recovered",
        attempts: 2,
      });
      assert.deepEqual(calls, [
        "status",
        `reconnect:${SERVER}`,
        "status",
        `reconnect:${SERVER}`,
        "status",
      ]);
    }),
  );

  it.effect("reports the server error when every reconnect fails", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({
        statuses: ["failed"],
        error: "connect ETIMEDOUT 127.0.0.1:3773",
      });
      assert.deepEqual(yield* runRecovery(query, "failed"), {
        status: "unavailable",
        reason: "connect ETIMEDOUT 127.0.0.1:3773",
      });
      assert.equal(calls.filter((call) => call.startsWith("reconnect")).length, 3);
    }),
  );

  it.effect("reports the reconnect error when the status has none", () =>
    Effect.gen(function* () {
      const failure = new Error("Claude Agent SDK query failed.", {
        cause: new Error("read ECONNRESET"),
      });
      const { query } = fakeQuery({
        statuses: ["failed"],
        reconnects: [failure, failure, failure],
      });
      assert.deepEqual(yield* runRecovery(query, "failed"), {
        status: "unavailable",
        reason: "read ECONNRESET",
      });
    }),
  );

  it.effect("waits for a pending server and leaves it alone when it connects", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({ statuses: ["pending", "pending", "connected"] });
      assert.deepEqual(yield* runRecovery(query, "pending"), { status: "connected" });
      assert.deepEqual(calls, ["status", "status", "status"]);
    }),
  );

  it.effect("reconnects a pending server that ends in failed", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({ statuses: ["pending", "failed", "connected"] });
      assert.deepEqual(yield* runRecovery(query, "pending"), {
        status: "recovered",
        attempts: 1,
      });
      assert.deepEqual(calls, ["status", "status", `reconnect:${SERVER}`, "status"]);
    }),
  );

  it.effect("stops waiting for a server that stays pending", () =>
    Effect.gen(function* () {
      const { query, calls } = fakeQuery({ statuses: ["pending"] });
      assert.deepEqual(yield* runRecovery(query, "pending"), { status: "pending" });
      assert.equal(calls.length, 10);
    }),
  );
});
