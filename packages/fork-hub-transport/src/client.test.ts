import { describe, expect, it } from "vite-plus/test";
import { WebSocket } from "ws";

import { startTestBroker } from "../test/broker.testkit.ts";
import { fixture } from "../test/pc.testkit.ts";
import { EncryptedHubClient, HubConnectError } from "./client.ts";
import { createHubNetwork } from "./network.ts";
import { createNodeHubClient } from "./node.ts";
import { generateIdentity } from "./secure.ts";

async function* chunks(count: number) {
  for (let index = 0; index < count; index += 1) yield new Uint8Array(100_000).fill(index);
}

describe("connection failures", () => {
  it.each([
    [4401, "sign-in"],
    [4403, "refused"],
    [4404, "pc-offline"],
    [4429, "busy"],
    [1008, "protocol"],
    [1012, "unreachable"],
  ])("maps close code %i to %s", async (code, failure) => {
    const hub = await startTestBroker({ refuseApp: code });
    const identity = await generateIdentity();
    const client = createNodeHubClient({
      session: async () => hub.session,
      identity: async () => identity.privateKey,
    });
    client.register({ hubUrl: hub.url, route: hub.route, peerId: identity.peerId });
    const error = await client.open(hub.route).catch((cause: unknown) => cause);
    await hub.close();
    expect(error).toBeInstanceOf(HubConnectError);
    expect(error).toMatchObject({ failure, closeCode: code });
    expect(`${String(error)}${(error as Error).stack}`).not.toMatch(
      new RegExp(`${hub.session}|${hub.route}|${identity.peerId}`),
    );
  });

  it("asks for a sign-in without a session and opens no socket", async () => {
    const identity = await generateIdentity();
    let sockets = 0;
    const client = new EncryptedHubClient({
      session: async () => null,
      identity: async () => identity.privateKey,
      socketFactory: (url) => {
        sockets += 1;
        return new WebSocket(url);
      },
    });
    const route = "0123456789abcdef0123456789abcdef";
    client.register({ hubUrl: "http://127.0.0.1:1", route, peerId: identity.peerId });
    await expect(client.open(route)).rejects.toMatchObject({ failure: "sign-in" });
    expect(sockets).toBe(0);
  });

  it("refuses a PC with another key, and connects after the right key is registered", async () => {
    await using test = await fixture();
    const other = await generateIdentity();
    test.client.register({ ...test.address, peerId: other.peerId });
    await expect(test.client.open(test.hub.route)).rejects.toMatchObject({ failure: "wrong-pc" });
    test.client.register(test.address);
    await test.client.open(test.hub.route);
  });
});

describe("requests", () => {
  it("connects again when the saved connection just closed", async () => {
    await using test = await fixture();
    const sockets: WebSocket[] = [];
    const client = new EncryptedHubClient({
      session: async () => test.hub.session,
      identity: async () => test.phone.privateKey,
      socketFactory: (url) => {
        const socket = new WebSocket(url);
        sockets.push(socket);
        return socket;
      },
    });
    client.register(test.address);
    expect((await client.fetch(`${test.base}/a`)).status).toBe(200);
    // The socket is closing, and its close event did not arrive yet.
    sockets[0]!.close();
    expect((await client.fetch(`${test.base}/b`)).status).toBe(200);
    expect(sockets).toHaveLength(2);
    expect(test.local.requests.map(({ url }) => url)).toEqual(["/a", "/b"]);
    client.dispose();
  });

  it("sends a body as bytes and as an async iterable", async () => {
    await using test = await fixture();
    const send = async (body: Uint8Array | AsyncIterable<Uint8Array>) => {
      const response = await test.client.request({
        url: `${test.base}/upload`,
        method: "POST",
        headers: new Headers(),
        body,
      });
      return new Response(response.body).json();
    };
    expect(await send(new Uint8Array(3_000_000).fill(9))).toEqual({ size: 3_000_000, first: 9 });
    expect(await send(chunks(30))).toEqual({ size: 3_000_000, first: 0 });
  });

  it("rejects with the reason of the signal, and cancels the request on the PC", async () => {
    await using test = await fixture();
    const controller = new AbortController();
    const pending = test.client.request({
      url: `${test.base}/wait`,
      method: "GET",
      headers: new Headers(),
      signal: controller.signal,
    });
    const rejected = expect(pending).rejects.toThrow("the user left");
    await test.local.waiting;
    controller.abort(new Error("the user left"));
    await rejected;
    await test.local.cancelled;
    expect((await test.client.fetch(`${test.base}/large`)).status).toBe(200);
  });

  it("routes the global fetch and WebSocket, and restores them", async () => {
    await using test = await fixture();
    const [nativeFetch, nativeSocket] = [globalThis.fetch, globalThis.WebSocket];
    const network = createHubNetwork({
      session: async () => test.hub.session,
      identity: async () => test.phone.privateKey,
    });
    const urls = await network.prepare(test.address);
    const restore = network.install();
    try {
      // oxlint-disable-next-line effecttsgo/global-fetch -- The test checks the installed global.
      expect((await fetch(`${urls.httpBaseUrl}/large`)).status).toBe(200);
      const socket = new globalThis.WebSocket(`${urls.wsBaseUrl}/ws`);
      expect(
        await new Promise((resolve) => (socket.onmessage = (event) => resolve(event.data))),
      ).toBe("welcome");
      socket.close();
    } finally {
      restore();
    }
    expect([globalThis.fetch, globalThis.WebSocket]).toEqual([nativeFetch, nativeSocket]);
  });
});
