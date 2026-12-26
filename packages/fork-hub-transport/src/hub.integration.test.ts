import * as NodeEvents from "node:events";
import { describe, expect, it } from "vite-plus/test";
import { WebSocket } from "ws";

import { randomHex } from "../test/broker.testkit.ts";
import { hubMissing, startHub } from "../test/hub.testkit.ts";
import { fixture } from "../test/pc.testkit.ts";
import type { HubWebSocket } from "./client.ts";
import { serveLocalHubRequest, type LocalHubBridge } from "./localBridge.ts";
import { hubSocketUrl } from "./protocol.ts";

const opened = (socket: HubWebSocket) =>
  new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("The socket failed."));
  });

const register = async (url: string, message: object) => {
  const socket = new WebSocket(hubSocketUrl(url));
  await NodeEvents.EventEmitter.once(socket, "open");
  socket.send(JSON.stringify(message));
  const [code] = (await NodeEvents.EventEmitter.once(socket, "close")) as [number];
  return code;
};

describe.skipIf(hubMissing !== null)(`the real hub${hubMissing ? ` (${hubMissing})` : ""}`, () => {
  it("carries ranges, large bodies, and HEAD, and reuses the local connection", async () => {
    await using test = await fixture({ hub: await startHub() });
    const range = await test.client.fetch(`${test.base}/range`, {
      headers: { range: "bytes=1-3" },
    });
    expect([range.status, range.headers.get("content-range"), await range.text()]).toEqual([
      206,
      "bytes 1-3/5",
      "ell",
    ]);
    expect(range.headers.has("set-cookie")).toBe(false);
    const upload = await test.client.fetch(`${test.base}/upload`, {
      method: "POST",
      body: new Uint8Array(5_000_000).fill(42),
    });
    expect(await upload.json()).toEqual({ size: 5_000_000, first: 42 });
    const large = await test.client.fetch(`${test.base}/large`);
    const bytes = new Uint8Array(await large.arrayBuffer());
    expect([bytes.length, bytes.every((byte) => byte === 23)]).toEqual([2 * 1024 * 1024, true]);
    expect((await test.client.fetch(`${test.base}/file`, { method: "HEAD" })).body).toBeNull();
    expect(test.local.connections.size).toBeLessThanOrEqual(2);
    test.client.disconnect(test.hub.route);
    expect((await test.client.fetch(`${test.base}/file`)).status).toBe(200);
  });

  it("keeps WebSocket messages complete and in order, also after a pause", async () => {
    await using test = await fixture({ hub: await startHub() });
    const socket = test.client.socket(`${test.base.replace("https", "wss")}/ws`);
    socket.binaryType = "arraybuffer";
    const messages: unknown[] = [];
    let arrived = Promise.withResolvers<void>();
    socket.onmessage = ({ data }) => {
      messages.push(data instanceof ArrayBuffer ? new Uint8Array(data).length : data);
      arrived.resolve();
    };
    await opened(socket);
    socket.send("text");
    socket.send(new Uint8Array(1_500_000).fill(17));
    socket.send("");
    while (messages.length < 4) {
      await arrived.promise;
      arrived = Promise.withResolvers();
    }
    expect(messages).toEqual(["welcome", "text", 1_500_000, ""]);
    socket.pause();
    socket.send("paused");
    await socket.flushed();
    await (await test.client.fetch(`${test.base}/file`)).text();
    expect(messages).toHaveLength(4);
    socket.resume();
    await arrived.promise;
    expect(messages[4]).toBe("paused");
    const closed = new Promise((resolve) => (socket.onclose = resolve));
    socket.close(4000, "bye");
    expect(await closed).toMatchObject({ code: 4000 });
  });

  it("serves the native listener of the phone", async () => {
    await using test = await fixture({ hub: await startHub() });
    const calls: unknown[] = [];
    const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    const inbox = [{ data: new TextEncoder().encode("hello"), binary: false }];
    const echoed = Promise.withResolvers<null>();
    const bridge: LocalHubBridge = {
      read: async () => null,
      respond: async (_id, status) => void calls.push(status),
      write: async (_id, bytes) => void calls.push(text(bytes)),
      finish: async () => void calls.push("finish"),
      close: () => {},
      upgrade: async () => void calls.push("upgrade"),
      readSocket: async () => inbox.shift() ?? echoed.promise,
      writeSocket: async (_id, bytes) => {
        calls.push(text(bytes));
        if (text(bytes) === "hello") echoed.resolve(null);
      },
      closeSocket: async (_id, code) => void calls.push(code),
    };
    const serve = (path: string, websocket: boolean) =>
      serveLocalHubRequest(
        test.client,
        bridge,
        { id: "1", route: test.hub.route, method: "GET", path, headers: [], websocket },
        new AbortController().signal,
      );
    await serve("/range", false);
    await serve("/ws", true);
    await serve("/refused", true);
    expect(calls).toEqual([
      206,
      "ell",
      "finish",
      "upgrade",
      "welcome",
      "hello",
      1000,
      502,
      "finish",
    ]);
  });

  it("keeps routes and tickets for their owners", async () => {
    await using test = await fixture({ hub: await startHub() });
    const { url, route, secret, session } = test.hub;
    expect(await register(url, { type: "host", v: 1, route, secret })).toBe(4403);
    expect(
      await register(url, { type: "host", v: 1, route, secret: `t3pc_${route}_${randomHex(32)}` }),
    ).toBe(4403);
    expect(await register(url, { type: "client", v: 1, route, session: "wrong" })).toBe(4401);
    expect(await register(url, { type: "client", v: 1, route: randomHex(16), session })).toBe(4404);
    expect(
      await register(url, { type: "session", v: 1, id: randomHex(32), ticket: randomHex(32) }),
    ).toBe(1008);
    await test.client.open(route);
  });

  it("writes no secret, session, or route to its output", async () => {
    const hub = await startHub();
    {
      await using test = await fixture({ hub });
      await (await test.client.fetch(`${test.base}/file`)).text();
    }
    expect(hub.output.join("\n")).not.toMatch(
      new RegExp([hub.secret, hub.session, hub.route].join("|")),
    );
  });
});
