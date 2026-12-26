import { describe, expect, it } from "vite-plus/test";

import {
  encodeFrame,
  FRAME_BYTES,
  FrameDecoder,
  FrameKind,
  hubRouteFromUrl,
  readJson,
  validateHubAddress,
  virtualHubOrigin,
} from "./protocol.ts";

const route = "0123456789abcdef0123456789abcdef";
const peerId = "12D3KooWexampleexample";
const hubUrl = "https://hub.example.com";

describe("hub address", () => {
  it.each(["https://hub.example.com/", "http://127.0.0.1:8788", "http://[::1]:8788"])(
    "accepts %s",
    (value) => {
      expect(validateHubAddress({ hubUrl: value, route, peerId }).hubUrl).toBe(
        value.replace(/\/$/, ""),
      );
    },
  );

  it.each([
    { hubUrl: "http://hub.example.com" },
    { hubUrl: "http://127.0.0.1.example.com" },
    { hubUrl: "https://hub.example.com/path" },
    { hubUrl: "https://user:pass@hub.example.com" },
    { hubUrl: "https://hub.example.com/?a=1" },
    { hubUrl: "https://hub.example.com/#a" },
    { hubUrl: "not a url" },
    { route: route.slice(1) },
    { route: route.toUpperCase() },
    { peerId: "short" },
  ])("refuses %o with a text that shows no value", (change) => {
    expect(() => validateHubAddress({ hubUrl, route, peerId, ...change })).toThrow(
      /^The hub address is not valid\.$/,
    );
  });

  it("finds a route only in the virtual host name", () => {
    expect(hubRouteFromUrl(`${virtualHubOrigin(route)}/ws`)).toBe(route);
    expect(hubRouteFromUrl(`${virtualHubOrigin(route)}.example.com/`)).toBeNull();
    expect(hubRouteFromUrl(`https://example.com/${route}.t3-hub.invalid`)).toBeNull();
  });
});

describe("frames", () => {
  it("reads frames that arrive in small parts", () => {
    const bytes = [
      encodeFrame(FrameKind.Data, 1, new Uint8Array([1, 2, 3])),
      encodeFrame(FrameKind.End, 1),
    ].flatMap((frame) => [...frame]);
    const decoder = new FrameDecoder();
    expect(bytes.flatMap((byte) => [...decoder.push(new Uint8Array([byte]))])).toEqual([
      { kind: FrameKind.Data, id: 1, payload: new Uint8Array([1, 2, 3]) },
      { kind: FrameKind.End, id: 1, payload: new Uint8Array() },
    ]);
  });

  it.each([
    ["an unknown kind", 11, 1, 0],
    ["no stream", FrameKind.Data, 0, 0],
    ["too many bytes", FrameKind.Data, 1, FRAME_BYTES + 1],
  ])("refuses a frame with %s before its data arrives", (_name, kind, id, length) => {
    const head = new Uint8Array(9);
    const view = new DataView(head.buffer);
    view.setUint8(0, kind);
    view.setUint32(1, id);
    view.setUint32(5, length);
    expect(() => [...new FrameDecoder().push(head)]).toThrow("Invalid hub frame.");
  });

  it("does not repeat invalid JSON in the error", () => {
    expect(() => readJson(new TextEncoder().encode('{"token":secret}'))).toThrow(
      /^Invalid hub message\.$/,
    );
  });
});
