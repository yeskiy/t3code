// Adapted from njzydark/t3code (MIT). See NOTICE.md.
export const HUB_PROTOCOL = "t3-fork-hub/1";
export const HUB_VERSION = 1;
export const FRAME_BYTES = 60 * 1024;
/** Flow control counts this for each frame, so that many tiny frames cannot use much memory. */
export const FRAME_COST = 256;
export const STREAM_WINDOW = 1024 * 1024;
export const MAX_STREAMS = 64;
export const MAX_SOCKET_MESSAGE = 16 * 1024 * 1024;
export const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** Received bytes of all streams of a connection that no reader took. */
export const MAX_UNREAD_BYTES = 32 * 1024 * 1024;
/** Bytes that wait for a peer that reads slowly. */
export const MAX_UNSENT_BYTES = 8 * 1024 * 1024;

export type HubFailure =
  | "sign-in"
  | "refused"
  | "pc-offline"
  | "busy"
  | "wrong-pc"
  | "unreachable"
  | "protocol";

const FAILURE_TEXT: Readonly<Record<HubFailure, string>> = {
  "sign-in": "The hub needs a new sign-in.",
  refused: "The hub refused this PC.",
  "pc-offline": "The PC is not connected to the hub.",
  busy: "The hub has too many connections.",
  "wrong-pc": "Another computer answered instead of the paired PC.",
  unreachable: "The hub connection failed.",
  protocol: "The hub connection received invalid data.",
};

const FAILURE_BY_CODE: Readonly<Record<number, HubFailure>> = {
  1008: "protocol",
  4401: "sign-in",
  4403: "refused",
  4404: "pc-offline",
  4429: "busy",
};

export const failureForClose = (code: number | undefined): HubFailure =>
  FAILURE_BY_CODE[code ?? 0] ?? "unreachable";

/** The text is fixed for each failure, so the error can go to a log. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- The Android app catches this error outside Effect.
export class HubConnectError extends Error {
  override readonly name = "HubConnectError";
  readonly failure: HubFailure;
  readonly closeCode: number | null;

  constructor(failure: HubFailure, closeCode: number | null) {
    super(FAILURE_TEXT[failure]);
    this.failure = failure;
    this.closeCode = closeCode;
  }
}

export const FrameKind = {
  Open: 1,
  Head: 2,
  Data: 3,
  End: 4,
  Reset: 5,
  Credit: 6,
  Text: 7,
  Binary: 8,
  Ping: 9,
  Pong: 10,
} as const;
export type FrameKind = (typeof FrameKind)[keyof typeof FrameKind];

const FRAME_HEAD = 9;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const jsonBytes = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));

export function readJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    // The parser error can hold a part of the message.
    throw new Error("Invalid hub message.");
  }
}

export function uint32Bytes(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

export function readUint32(bytes: Uint8Array): number {
  if (bytes.length !== 4) throw new Error("Invalid hub frame.");
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
}

export const bytesToBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));

export const base64ToBytes = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (character) => character.charCodeAt(0));

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function encodeFrame(
  kind: FrameKind,
  id: number,
  payload: Uint8Array = new Uint8Array(),
): Uint8Array {
  if (payload.byteLength > FRAME_BYTES) throw new Error("The hub frame is too large.");
  const bytes = new Uint8Array(FRAME_HEAD + payload.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, kind);
  view.setUint32(1, id);
  view.setUint32(5, payload.byteLength);
  bytes.set(payload, FRAME_HEAD);
  return bytes;
}

export class FrameDecoder {
  private buffer = new Uint8Array();

  *push(bytes: Uint8Array): Generator<{ kind: FrameKind; id: number; payload: Uint8Array }> {
    const next = new Uint8Array(this.buffer.length + bytes.length);
    next.set(this.buffer);
    next.set(bytes, this.buffer.length);
    const view = new DataView(next.buffer);
    let offset = 0;
    while (next.length - offset >= FRAME_HEAD) {
      const kind = view.getUint8(offset);
      const id = view.getUint32(offset + 1);
      const end = offset + FRAME_HEAD + view.getUint32(offset + 5);
      if (kind < 1 || kind > FrameKind.Pong || id === 0 || end - offset > FRAME_HEAD + FRAME_BYTES)
        throw new Error("Invalid hub frame.");
      if (next.length < end) break;
      yield { kind: kind as FrameKind, id, payload: next.slice(offset + FRAME_HEAD, end) };
      offset = end;
    }
    this.buffer = next.slice(offset);
  }
}

export interface HubAddress {
  readonly hubUrl: string;
  readonly route: string;
  readonly peerId: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Gives the URL of a plain origin: no user, path, query, or fragment. */
export function parseOrigin(value: string): URL | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.pathname === "/" && !url.username && !url.password && !/[?#]/.test(value)
    ? url
    : null;
}

export const isLoopbackHttp = (url: URL): boolean =>
  url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);

/** Accepts an HTTPS origin, or HTTP on this computer. */
export function validateHubAddress(input: HubAddress): HubAddress {
  const url = parseOrigin(input.hubUrl);
  if (
    !url ||
    (url.protocol !== "https:" && !isLoopbackHttp(url)) ||
    !/^[a-f0-9]{32}$/.test(input.route) ||
    !/^[A-Za-z0-9]{20,128}$/.test(input.peerId)
  )
    throw new Error("The hub address is not valid.");
  return { hubUrl: url.origin, route: input.route, peerId: input.peerId };
}

export function hubSocketUrl(hubUrl: string): string {
  const url = new URL("/v1/socket", hubUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export const virtualHubOrigin = (route: string): string => `https://${route}.t3-hub.invalid`;

export const hubRouteFromUrl = (value: string): string | null =>
  URL.canParse(value)
    ? (/^([a-f0-9]{32})\.t3-hub\.invalid$/.exec(new URL(value).hostname)?.[1] ?? null)
    : null;

export function hubRequestPath(value: string): string {
  const url = new URL(value);
  return url.pathname + url.search;
}
