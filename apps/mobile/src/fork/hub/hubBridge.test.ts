import type { LocalHubRequest } from "@t3tools/fork-hub-transport/local-bridge";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { fixture } from "../../../../../packages/fork-hub-transport/test/pc.testkit.ts";
import { createHubBridge, type NativeHubBridge } from "./hubBridge";

const ROUTE = "0123456789abcdef".repeat(2);
const PC = `${ROUTE}.t3-hub.invalid`;
const BASE = `http://127.0.0.1:4000/${"a".repeat(64)}`;
const logged = vi.fn();

beforeEach(() => {
  logged.mockClear();
  (["log", "info", "warn", "error", "debug"] as const).forEach((method) =>
    vi.spyOn(console, method).mockImplementation(logged),
  );
});
afterEach(() => vi.restoreAllMocks());

/** The listener of the phone. It keeps the answer of each request and never sees an address. */
function fakeNative() {
  const listeners = new Map<string, (event: never) => void>();
  const upload = [new Uint8Array(3).fill(7), new Uint8Array(2).fill(7)];
  const calls: string[] = [];
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  const ended = Promise.withResolvers<void>();
  const native: NativeHubBridge = {
    open: async (route) => {
      calls.push(`open ${route}`);
      return BASE;
    },
    pause: (route) => void calls.push(`pause ${route}`),
    addListener: (event: string, listener: (event: never) => void) => {
      listeners.set(event, listener);
      return { remove: () => void listeners.delete(event) };
    },
    read: async () => upload.shift() ?? null,
    respond: async (_id, status) => void calls.push(`status ${status}`),
    write: async (_id, bytes) => void calls.push(text(bytes)),
    finish: async () => void calls.push("finish"),
    close: () => {
      calls.push("close");
      ended.resolve();
    },
    upgrade: async () => {},
    readSocket: async () => null,
    writeSocket: async () => {},
    closeSocket: async () => {},
  };
  const emit = (event: "request" | "closed", value: Partial<LocalHubRequest>) =>
    listeners.get(event)?.(value as never);
  return { native, calls, listeners, emit, ended: ended.promise };
}

const client = {} as Parameters<typeof createHubBridge>[1];
const request = { id: "1", method: "GET", headers: [], websocket: false };

it("gives native code the local address of a PC, and never its route", async () => {
  const { native, calls } = fakeNative();
  const bridge = createHubBridge(native, client);
  const image = `https://${PC}/api/assets/t/a.png?v=1`;
  expect(bridge.nativeUrl(image)).toBe("https://t3-hub.invalid/api/assets/t/a.png?v=1");
  await bridge.open(ROUTE);
  expect(bridge.nativeUrl(image)).toBe(`${BASE}/api/assets/t/a.png?v=1`);
  expect(bridge.nativeUrl(`wss://${PC}/api/preview/tunnel?wsTicket=t`)).toBe(
    `${BASE.replace("http", "ws")}/api/preview/tunnel?wsTicket=t`,
  );
  const other = `https://${"f".repeat(32)}.t3-hub.invalid/a`;
  expect(bridge.nativeUrl(other)).toBe("https://t3-hub.invalid/a");
  expect(bridge.nativeUrl("http://192.168.1.5:3773/a")).toBe("http://192.168.1.5:3773/a");
  expect(bridge.nativeUrl(bridge.nativeUrl(image))).toBe(bridge.nativeUrl(image));
  bridge.close(ROUTE);
  expect(calls).toEqual([`open ${ROUTE}`, `pause ${ROUTE}`]);
  expect(bridge.nativeUrl(image)).toBe(`${BASE}/api/assets/t/a.png?v=1`);
});

it("keeps the PC connected when the listener cannot start", async () => {
  const { native } = fakeNative();
  const refused = createHubBridge(
    { ...native, open: () => Promise.reject(new Error("x")) },
    client,
  );
  await refused.open(ROUTE);
  expect(refused.nativeUrl(`https://${PC}/a`)).toBe("https://t3-hub.invalid/a");
  const missing = createHubBridge(null, client);
  await missing.open(ROUTE);
  expect(missing.nativeUrl(`https://${PC}/a`)).toBe("https://t3-hub.invalid/a");
});

it("carries a download and an upload to the PC", async () => {
  await using pc = await fixture();
  const download = fakeNative();
  createHubBridge(download.native, pc.client).start();
  download.emit("request", { ...request, route: pc.hub.route, path: "/range" });
  await download.ended;
  expect(download.calls).toEqual(["status 206", "ell", "finish", "close"]);
  const upload = fakeNative();
  createHubBridge(upload.native, pc.client).start();
  upload.emit("request", { ...request, route: pc.hub.route, method: "POST", path: "/upload" });
  await upload.ended;
  expect(upload.calls[1]).toBe('{"size":5,"first":7}');
  expect(logged).not.toHaveBeenCalled();
});

it("stops the request on the PC when the player goes away", async () => {
  await using pc = await fixture();
  const player = fakeNative();
  const stop = createHubBridge(player.native, pc.client).start();
  player.emit("request", { ...request, route: pc.hub.route, path: "/wait" });
  await pc.local.waiting;
  player.emit("closed", { id: "1" });
  await pc.local.cancelled;
  await player.ended;
  expect(player.calls).toEqual(["close"]);
  stop();
  expect(player.listeners.size).toBe(0);
  expect(logged).not.toHaveBeenCalled();
});
