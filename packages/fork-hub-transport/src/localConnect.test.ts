import * as NodeNet from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { localConnection } from "./localConnect.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Each code fails one attempt. After the last code, an attempt opens. */
function dial(codes: ReadonlyArray<string>) {
  const attempts: unknown[] = [];
  const done = vi.fn();
  localConnection((options) => {
    const code = codes[attempts.length];
    attempts.push(options);
    const socket = new NodeNet.Socket();
    queueMicrotask(() =>
      code
        ? socket.emit("error", Object.assign(new Error(code), { code }))
        : socket.emit("connect"),
    );
    return socket;
  })({ host: "127.0.0.1", port: 1, path: "/ws?ticket=x" }, done);
  return { attempts, done };
}

it("dials again after a dropped local connection, and gives one socket", async () => {
  const { attempts, done } = dial(["ETIMEDOUT", "ECONNREFUSED", "ETIMEDOUT"]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(attempts).toHaveLength(4);
  expect(attempts[3]).toEqual({ host: "127.0.0.1", port: 1, path: undefined });
  expect(done.mock.calls).toEqual([[null, expect.any(NodeNet.Socket)]]);
});

it.each([
  ["another error", ["EACCES"], 1],
  ["a server that is down", Array.from({ length: 1_000 }, () => "ECONNREFUSED"), 61],
])("gives up after %s", async (_name, codes, count) => {
  const { attempts, done } = dial(codes);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts).toHaveLength(count);
  expect(done.mock.calls).toEqual([
    [expect.objectContaining({ code: codes[0] }), expect.any(NodeNet.Socket)],
  ]);
});
