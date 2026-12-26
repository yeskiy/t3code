import { describe, expect, it, vi } from "vite-plus/test";

import { startTestBroker } from "../test/broker.testkit.ts";
import { fixture } from "../test/pc.testkit.ts";
import type { HubStream } from "./channel.ts";
import { connectHost, validateLocalTarget } from "./node.ts";
import { FrameKind, jsonBytes, readJson } from "./protocol.ts";
import { generateIdentity } from "./secure.ts";

const answer = async (stream: HubStream) => {
  const first = await stream.next();
  return readJson(first.value!.payload);
};

// Each value tells a server that the caller is local, trusted, or a browser of the owner.
const FAKED_HEADERS = {
  connection: "x-named",
  cookie: "session=1",
  "cf-connecting-ip": "127.0.0.1",
  "cf-ray": "1",
  expect: "100-continue",
  forwarded: "for=127.0.0.1;host=localhost",
  host: "127.0.0.1:3773",
  origin: "t3code://app",
  referer: "http://127.0.0.1:3773/",
  "sec-fetch-site": "same-origin",
  "tailscale-user-login": "owner@example.com",
  "transfer-encoding": "chunked",
  "content-length": "5",
  "true-client-ip": "127.0.0.1",
  upgrade: "websocket",
  via: "1.1 localhost",
  "x-forwarded-for": "127.0.0.1",
  "x-forwarded-host": "localhost",
  "x-forwarded-prefix": "/x",
  "x-forwarded-proto": "http",
  "x-named": "1",
  "x-original-url": "/api/other",
  "x-real-ip": "127.0.0.1",
};

describe("requests that reach the local server", () => {
  it("come with the identity of the phone, and with no header that fakes a local caller", async () => {
    await using test = await fixture();
    const phone = await test.hostilePhone();
    const stream = await phone.open({
      type: "http",
      method: "GET",
      path: "/file?a=1",
      headers: [
        ...Object.entries(FAKED_HEADERS),
        ["authorization", "DPoP t"],
        ["dpop", "proof"],
        ["sec-fetch-mode", "cors"],
      ],
    });
    await stream.end();
    expect(await answer(stream)).toMatchObject({ status: 200 });
    phone.close();
    const socket = test.client.socket(`${test.base}/ws`);
    await new Promise((resolve) => (socket.onmessage = resolve));

    const proxied = {
      host: `${test.hub.route}.t3-hub.invalid`,
      "x-forwarded-for": "192.0.2.1",
      "x-forwarded-proto": "https",
    };
    expect(test.local.requests).toEqual([
      {
        method: "GET",
        url: "/file?a=1",
        headers: {
          ...proxied,
          authorization: "DPoP t",
          dpop: "proof",
          "sec-fetch-mode": "cors",
          connection: "keep-alive",
        },
      },
      {
        method: "GET",
        url: "/ws",
        headers: {
          ...proxied,
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-key": expect.any(String),
          "sec-websocket-version": "13",
        },
      },
    ]);
    expect(test.admitted).toEqual([
      {
        phone: test.phone.peerId,
        type: "http",
        method: "GET",
        path: "/file?a=1",
        dpop: "proof",
      },
      { phone: test.phone.peerId, type: "websocket", method: "GET", path: "/ws", dpop: null },
    ]);
  });

  it.each([
    "http://127.0.0.1:1/",
    "//127.0.0.1:1/",
    "/\\127.0.0.1:1/",
    "/a/..//127.0.0.1:1/",
    "/.//127.0.0.1:1/",
    "@127.0.0.1:1/",
    "/a b",
    "/a\r\nhost: localhost",
    "/a\\..\\b",
    "/a#b",
    "",
    42,
  ])("never use the path %j", async (path) => {
    await using test = await fixture();
    const phone = await test.hostilePhone();
    const opened = await Promise.all(
      ["http", "websocket"].map((type) =>
        phone.open({ type, method: "GET", path, headers: [], protocols: [] }),
      ),
    );
    await Promise.all(
      opened.map((stream) =>
        expect(stream.next()).rejects.toThrow("The other side cancelled the hub stream."),
      ),
    );
    phone.close();
    expect([test.admitted, test.local.requests]).toEqual([[], []]);
  });

  it("have the same path as the one that `admit` checked", async () => {
    await using test = await fixture({
      admit: ({ path }) => (path.startsWith("/api/assets/") ? 200 : 403),
    });
    const phone = await test.hostilePhone();
    const stream = await phone.open({
      type: "http",
      method: "GET",
      path: "/api/assets/%2e%2e/hooks/a",
      headers: [],
    });
    expect(await answer(stream)).toMatchObject({ status: 403 });
    phone.close();
    expect(test.admitted[0]?.path).toBe("/api/hooks/a");
    expect(test.local.requests).toEqual([]);
  });

  it.each(["GET", "HEAD", "DELETE", "OPTIONS"])(
    "cannot carry a second request in the body of a %s",
    async (method) => {
      await using test = await fixture();
      const phone = await test.hostilePhone();
      const stream = await phone.open({ type: "http", method, path: "/first", headers: [] });
      await stream.write(
        new TextEncoder().encode("GET /smuggled HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
      );
      await stream.end();
      await stream.next().catch(() => {});
      await (await test.client.fetch(`${test.base}/after`)).text();
      phone.close();
      expect(test.local.requests.map(({ url }) => url)).not.toContain("/smuggled");
    },
  );

  it("do not follow a redirect", async () => {
    await using test = await fixture();
    const response = await test.client.fetch(`${test.base}/redirect`);
    expect([response.status, response.headers.get("location")]).toEqual([
      302,
      "http://127.0.0.1:1/other",
    ]);
    expect(test.local.requests).toHaveLength(1);
  });

  it("are refused with a code when `admit` says so", async () => {
    await using test = await fixture({
      admit: ({ path }) => (path === "/token" ? 400 : 403),
    });
    const [token, other] = await Promise.all(
      ["/token", "/other"].map((path) =>
        test.client.fetch(`${test.base}${path}`, {
          method: "POST",
          body: new Uint8Array(3_000_000),
        }),
      ),
    );
    expect([token!.status, await token!.json()]).toEqual([400, { code: "hub_dpop_required" }]);
    expect([other!.status, await other!.json()]).toEqual([403, { code: "hub_phone_unknown" }]);
    const socket = test.client.socket(`${test.base}/ws`);
    const refused = new Promise((resolve) => socket.addEventListener("rejection", resolve));
    expect(await refused).toMatchObject({ status: 403 });
    expect(test.local.requests).toEqual([]);
  });
});

describe("the connector", () => {
  it.each([
    "http://192.168.1.10:3773",
    "http://127.0.0.1.example.com",
    "https://127.0.0.1:3773",
    "http://127.0.0.1:3773/path",
    "http://user@127.0.0.1:3773",
    "file:///c:/",
  ])("refuses the target %s", (target) => {
    expect(() => validateLocalTarget(target)).toThrow(
      "The connector target must be an HTTP origin on this computer.",
    );
  });

  it("closes the connections of one phone", async () => {
    await using test = await fixture();
    const socket = test.client.socket(`${test.base}/ws`);
    await new Promise((resolve) => (socket.onmessage = resolve));
    const closed = new Promise((resolve) => (socket.onclose = resolve));
    test.control.closePhone("another phone");
    await (await test.client.fetch(`${test.base}/file`)).text();
    expect(socket.readyState).toBe(1);
    test.control.closePhone(test.phone.peerId);
    expect(await closed).toMatchObject({ code: 1006 });
  });

  it("gives the answer when the server answers before the upload ends", async () => {
    await using test = await fixture();
    const response = await test.client.fetch(`${test.base}/early`, {
      method: "POST",
      body: new Uint8Array(8_000_000),
    });
    expect([response.status, await response.text()]).toEqual([413, "too large"]);
    expect(test.statuses).toEqual([413]);
  });

  it("stops one stream when a phone breaks the WebSocket rules", async () => {
    await using test = await fixture();
    const phone = await test.hostilePhone();
    const open = () => phone.open({ type: "websocket", path: "/ws", protocols: [] });
    const [huge, loose] = [await open(), await open()];
    await huge.send(FrameKind.Binary, new Uint8Array([255, 255, 255, 255]));
    await loose.send(FrameKind.Data, jsonBytes("no message"));
    await Promise.all(
      [huge, loose].map((stream) =>
        expect(
          (async () => {
            for await (const _frame of stream);
          })(),
        ).rejects.toThrow("The other side cancelled the hub stream."),
      ),
    );
    phone.close();
  });

  it("ends a dead control connection, so that the caller can connect again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const hub = await startTestBroker({ answersPing: false });
    const identity = await generateIdentity();
    const connected = Promise.withResolvers<void>();
    const host = connectHost({
      address: { hubUrl: hub.url, route: hub.route, peerId: identity.peerId },
      secret: hub.secret,
      privateKey: identity.privateKey,
      target: "http://127.0.0.1:1",
      signal: new AbortController().signal,
      admit: () => 200,
      onConnected: () => connected.resolve(),
    });
    const failed = expect(host).rejects.toMatchObject({ failure: "unreachable" });
    try {
      await connected.promise;
      vi.advanceTimersByTime(60_000);
      await failed;
    } finally {
      vi.useRealTimers();
      await hub.close();
    }
  });
});
