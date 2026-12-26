// oxlint-disable effecttsgo/global-timers -- The Node socket adapter owns and clears its heartbeat timer.
// oxlint-disable effecttsgo/node-builtin-import -- This boundary forwards raw headers and bodies without `fetch`.
// Adapted from njzydark/t3code (MIT). See NOTICE.md.
import * as NodeHttp from "node:http";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import { defaultCrypto } from "@libp2p/noise/crypto";
import { WebSocket } from "ws";

import { HubChannel, type HubStream } from "./channel.ts";
import {
  decodeHeaders,
  EncryptedHubClient,
  readSocketFragments,
  writeSocketMessage,
  type HubClientOptions,
} from "./client.ts";
import { localConnection } from "./localConnect.ts";
import {
  failureForClose,
  FrameKind,
  HUB_VERSION,
  HubConnectError,
  hubSocketUrl,
  isLoopbackHttp,
  isRecord,
  jsonBytes,
  MAX_SOCKET_MESSAGE,
  parseOrigin,
  validateHubAddress,
  virtualHubOrigin,
  type HubAddress,
} from "./protocol.ts";
import { openSocket, secureSocket, type HubSocketFactory } from "./secure.ts";

const HEARTBEAT = 30_000;
const LOCAL_CONNECT_TIMEOUT = 15_000;
const MAX_PHONES = 32;
/** A documentation address (RFC 5737). The T3 server then treats the caller as remote. */
const PHONE_ADDRESS = "192.0.2.1";

const nodeSocket: HubSocketFactory = (url) => {
  const socket = new WebSocket(url, { maxPayload: 128 * 1024, perMessageDeflate: false });
  const state = { alive: true };
  socket.on("pong", () => {
    state.alive = true;
  });
  socket.once("open", () => {
    // A lost network gives no close event, so an unanswered ping ends the socket.
    const heartbeat = setInterval(() => {
      if (!state.alive) return socket.terminate();
      state.alive = false;
      socket.ping();
    }, HEARTBEAT);
    heartbeat.unref();
    socket.once("close", () => clearInterval(heartbeat));
  });
  return socket;
};

export const createNodeHubClient = (options: Omit<HubClientOptions, "socketFactory">) =>
  new EncryptedHubClient({ crypto: defaultCrypto, ...options, socketFactory: nodeSocket });

export interface HubStreamRequest {
  /** The identity that the phone proved in the handshake. */
  readonly phone: string;
  readonly type: "http" | "websocket";
  readonly method: string;
  /** The path and query, exactly as the local server gets them. */
  readonly path: string;
  readonly dpop: string | null;
}

export interface HubHostInput {
  readonly address: HubAddress;
  readonly secret: string;
  readonly privateKey: string;
  /** The loopback HTTP origin that gets each request. */
  readonly target: string;
  readonly signal: AbortSignal;
  readonly admit: (request: HubStreamRequest) => 200 | 400 | 403;
  /** The phone gets the answer after this ends, and gets no answer if it rejects. */
  readonly onHttpStatus?: (request: HubStreamRequest, status: number) => void | Promise<void>;
  readonly onConnected?: (control: { readonly closePhone: (phone: string) => void }) => void;
}

interface Local {
  readonly input: HubHostInput;
  readonly origin: URL;
  readonly agent: NodeHttp.Agent;
  readonly headers: Readonly<Record<string, string>>;
}

const connectLocal = localConnection();

export function validateLocalTarget(value: string): URL {
  const origin = parseOrigin(value);
  if (!origin || !isLoopbackHttp(origin))
    throw new Error("The connector target must be an HTTP origin on this computer.");
  return origin;
}

// These headers describe a connection, a browser, or a proxy. The server withholds the proof of an
// MCP app from a script by `sec-fetch-dest` and `sec-fetch-mode`, so only these two pass.
const REFUSED_HEADER =
  /^(?:connection|keep-alive|te|trailer|transfer-encoding|content-length|upgrade|expect|host|origin|referer|cookie2?|via|forwarded|accept-encoding|true-client-ip|x-(?:real|client|cluster-client)-ip|x-(?:forwarded|original|rewrite|http-method|envoy)(?:-.*)?|(?:proxy|sec(?!-fetch-(?:dest|mode)$)|cf|tailscale|fastly)-.*)$/;
const LOCAL_RESPONSE_HEADER =
  /^(?:connection|keep-alive|te|trailer|transfer-encoding|upgrade|set-cookie|proxy-.*)$/;

function requestHeaders(headers: Headers): Record<string, string> {
  const named = (headers.get("connection") ?? "")
    .toLowerCase()
    .split(",")
    .map((name) => name.trim());
  return Object.fromEntries(
    [...headers].filter(([name]) => !REFUSED_HEADER.test(name) && !named.includes(name)),
  );
}

const responseHeaders = (response: NodeHttp.IncomingMessage) =>
  Object.entries(response.headers).flatMap(([name, value]) =>
    LOCAL_RESPONSE_HEADER.test(name) || value === undefined
      ? []
      : [value].flat().map((entry) => [name, entry]),
  );

function requestTarget(origin: URL, path: unknown): URL {
  if (typeof path !== "string" || !/^\/(?![/\\])[^\\#\s]*$/.test(path))
    throw new Error("The request path is not valid.");
  const target = new URL(origin.origin + path);
  if (target.origin !== origin.origin || target.pathname.startsWith("//"))
    throw new Error("The request path is not valid.");
  return target;
}

const REFUSAL_CODE = { 400: "hub_dpop_required", 403: "hub_phone_unknown" } as const;

async function refuse(stream: HubStream, type: HubStreamRequest["type"], status: 400 | 403) {
  const headers = [["content-type", "application/json"]];
  await stream.head(type === "http" ? { status, headers } : { open: false, status, headers });
  if (type === "http") await stream.write(jsonBytes({ code: REFUSAL_CODE[status] }));
  await stream.end();
}

async function serveStream(local: Local, phone: string, stream: HubStream, metadata: unknown) {
  if (!isRecord(metadata)) throw new Error("Invalid hub stream.");
  const { type, method = "GET" } = metadata;
  if (type !== "http" && type !== "websocket") throw new Error("Invalid hub stream.");
  if (typeof method !== "string" || !/^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method))
    throw new Error("Invalid hub stream.");
  const target = requestTarget(local.origin, metadata.path);
  const headers = decodeHeaders(metadata.headers ?? []);
  const request: HubStreamRequest = {
    phone,
    type,
    method: type === "http" ? method : "GET",
    path: target.pathname + target.search,
    dpop: headers.get("dpop"),
  };
  const status = local.input.admit(request);
  if (status !== 200) await refuse(stream, type, status);
  else if (type === "http") await proxyHttp(local, stream, request, target, headers);
  else await proxyWebSocket(local, stream, request, target, metadata.protocols);
  // The answer is complete, so a body that still arrives has no reader.
  stream.cancel();
}

async function* bodyChunks(stream: HubStream, allowed: boolean) {
  for await (const { kind, payload } of stream) {
    if (kind !== FrameKind.Data || !allowed) throw new Error("Invalid hub request body.");
    if (payload.length > 0) yield payload;
  }
}

async function proxyHttp(
  local: Local,
  stream: HubStream,
  request: HubStreamRequest,
  target: URL,
  headers: Headers,
) {
  const hasBody = !["GET", "HEAD"].includes(request.method);
  const outgoing = NodeHttp.request(target, {
    method: request.method,
    headers: {
      ...requestHeaders(headers),
      ...local.headers,
      // Node sends a DELETE or OPTIONS body without a length, and the server reads it as a new request.
      ...(hasBody ? { "transfer-encoding": "chunked" } : {}),
    },
    agent: local.agent,
    signal: stream.signal,
  });
  let complete = false;
  try {
    const answer = new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
      outgoing.once("response", resolve);
      outgoing.on("error", reject);
      // An abort before the local connection opens gives no error event.
      outgoing.once("close", () => reject(new Error("The local request was aborted.")));
    });
    const upload = NodeStreamPromises.pipeline(
      NodeStream.Readable.from(bodyChunks(stream, hasBody), { objectMode: false }),
      outgoing,
    );
    void upload.catch(() => {});
    const response = await answer;
    const status = response.statusCode ?? 502;
    await local.input.onHttpStatus?.(request, status);
    await stream.head({ status, headers: responseHeaders(response) });
    for await (const chunk of response) await stream.write(chunk as Uint8Array);
    await stream.end();
    complete = outgoing.writableFinished && response.complete;
  } finally {
    // A complete exchange leaves its socket in the agent for the next request.
    if (!complete) outgoing.destroy();
  }
}

function messageBytes(data: Buffer | ArrayBuffer | Buffer[]): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return Array.isArray(data) ? Buffer.concat(data) : data;
}

async function proxyWebSocket(
  local: Local,
  stream: HubStream,
  request: HubStreamRequest,
  target: URL,
  protocols: unknown,
) {
  if (
    !Array.isArray(protocols) ||
    protocols.length > 16 ||
    !protocols.every((value): value is string => typeof value === "string")
  )
    throw new Error("Invalid hub WebSocket protocols.");
  target.protocol = "ws:";
  const socket = new WebSocket(target, protocols, {
    headers: local.headers,
    maxPayload: MAX_SOCKET_MESSAGE,
    perMessageDeflate: false,
    handshakeTimeout: LOCAL_CONNECT_TIMEOUT,
    createConnection: connectLocal,
  });
  const stop = () => socket.terminate();
  stream.signal.addEventListener("abort", stop, { once: true });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  let waiting = 0;
  // Each step of the output waits for the previous one, so that the phone gets them in order.
  let output = Promise.resolve();
  const send = (step: () => Promise<void>) => {
    output = output.then(step);
    void output.catch(() => stream.cancel());
  };
  try {
    socket.on("message", (data, binary) => {
      // The local server waits until the phone took each message.
      socket.pause();
      waiting += 1;
      send(async () => {
        await writeSocketMessage(stream, messageBytes(data), binary);
        waiting -= 1;
        if (waiting === 0) socket.resume();
      });
    });
    const refused = await new Promise<NodeHttp.IncomingMessage | null>((resolve, reject) => {
      socket.once("open", () => {
        send(() => stream.head({ open: true, protocol: socket.protocol }));
        resolve(null);
      });
      socket.once("unexpected-response", (_request, response) => resolve(response));
      socket.on("error", reject);
    });
    if (refused) {
      const status = refused.statusCode ?? 502;
      await local.input.onHttpStatus?.(request, status);
      await stream.head({ open: false, status, headers: responseHeaders(refused) });
      return await stream.end();
    }
    void closed.then(({ code, reason }) =>
      send(async () => {
        await stream.head({ closeCode: code, closeReason: reason });
        await stream.end();
      }),
    );
    const close = { code: 1000, reason: "" };
    await readSocketFragments(
      stream,
      ({ bytes, binary, last }) =>
        new Promise((resolve, reject) => {
          socket.send(bytes, { binary, fin: last }, (error) => (error ? reject(error) : resolve()));
        }),
      ({ closeCode, closeReason }) => {
        if (typeof closeCode !== "number" || typeof closeReason !== "string") return;
        const allowed = closeCode === 1000 || (closeCode >= 3000 && closeCode <= 4999);
        close.code = allowed ? closeCode : 1000;
        close.reason = closeReason;
      },
    );
    socket.close(close.code, close.reason);
    await closed;
    await output;
  } finally {
    stream.signal.removeEventListener("abort", stop);
    if (socket.readyState !== WebSocket.CLOSED) stop();
  }
}

function readSessionRequest(data: unknown): { readonly id: string; readonly ticket: string } {
  if (typeof data === "string" && data.length <= 1024) {
    const request: unknown = JSON.parse(data);
    if (
      isRecord(request) &&
      request.type === "session" &&
      request.v === HUB_VERSION &&
      typeof request.id === "string" &&
      typeof request.ticket === "string" &&
      /^[a-f0-9]{64}$/.test(request.id) &&
      /^[a-f0-9]{64}$/.test(request.ticket)
    )
      return { id: request.id, ticket: request.ticket };
  }
  throw new Error("Invalid hub session request.");
}

/**
 * Connects this PC to the hub and forwards the requests of phones to `target`.
 * Ends when `signal` aborts, and rejects with `HubConnectError` when the hub connection ends.
 */
export async function connectHost(input: HubHostInput): Promise<void> {
  const address = validateHubAddress(input.address);
  const origin = validateLocalTarget(input.target);
  const url = hubSocketUrl(address.hubUrl);
  const stopped = new AbortController();
  const signal = AbortSignal.any([input.signal, stopped.signal]);
  const phones = new Map<symbol, { readonly phone: string; readonly channel: HubChannel } | null>();
  const agent = Object.assign(
    new NodeHttp.Agent({ keepAlive: true, maxFreeSockets: 8, scheduling: "lifo" }),
    { createConnection: connectLocal },
  );
  const local: Local = {
    input,
    origin,
    agent,
    headers: {
      host: new URL(virtualHubOrigin(address.route)).host,
      "x-forwarded-proto": "https",
      "x-forwarded-for": PHONE_ADDRESS,
    },
  };

  const servePhone = async (id: string, ticket: string) => {
    if (phones.size >= MAX_PHONES) return;
    const key = Symbol();
    phones.set(key, null);
    try {
      const { wire, remotePeer: phone } = await secureSocket({
        socket: await openSocket(
          url,
          { type: "session", v: HUB_VERSION, id, ticket },
          nodeSocket,
          signal,
        ),
        privateKey: input.privateKey,
        initiator: false,
        route: address.route,
        crypto: defaultCrypto,
        signal,
      });
      const channel = new HubChannel(wire, (stream, metadata) =>
        serveStream(local, phone, stream, metadata),
      );
      phones.set(key, { phone, channel });
      if (signal.aborted) channel.close();
      await channel.done;
    } finally {
      phones.delete(key);
    }
  };

  try {
    const control = await openSocket(
      url,
      { type: "host", v: HUB_VERSION, route: address.route, secret: input.secret },
      nodeSocket,
      signal,
    );
    const ended = new Promise<number | undefined>((resolve, reject) => {
      const stop = () => {
        control.socket.close();
        resolve(undefined);
      };
      signal.addEventListener("abort", stop);
      if (signal.aborted) stop();
      void control.closed.then(resolve);
      control.read((data) => {
        try {
          const { id, ticket } = readSessionRequest(data);
          void servePhone(id, ticket).catch(() => {});
        } catch {
          reject(new HubConnectError("protocol", null));
        }
      });
    });
    void ended.catch(() => {});
    input.onConnected?.({
      closePhone: (phone) =>
        phones.forEach((entry) => {
          if (entry?.phone === phone) entry.channel.close();
        }),
    });
    const code = await ended;
    if (!input.signal.aborted) throw new HubConnectError(failureForClose(code), code ?? null);
  } catch (error) {
    if (!input.signal.aborted) throw error;
  } finally {
    stopped.abort();
    phones.forEach((entry) => entry?.channel.close());
    agent.destroy();
  }
}
