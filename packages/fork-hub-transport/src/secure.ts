// oxlint-disable effecttsgo/global-date -- The clock also counts the time while a phone sleeps.
// oxlint-disable effecttsgo/global-timers -- The socket adapter owns and clears its handshake and drain timers.
// Adapted from njzydark/t3code (MIT). See NOTICE.md.
import { generateKeyPair, privateKeyFromProtobuf, privateKeyToProtobuf } from "@libp2p/crypto/keys";
import type { Logger, MessageStream, PrivateKey, Upgrader } from "@libp2p/interface";
import { type ICryptoInterface, noise, pureJsCrypto } from "@libp2p/noise";
import { peerIdFromPrivateKey, peerIdFromString } from "@libp2p/peer-id";
import { AbstractMessageStream } from "@libp2p/utils";
import type { Uint8ArrayList } from "uint8arraylist";

import {
  base64ToBytes,
  bytesToBase64,
  failureForClose,
  HUB_PROTOCOL,
  HubConnectError,
  MAX_BUFFERED_BYTES,
} from "./protocol.ts";

const CONNECT_TIMEOUT = 15_000;
// The hub waits 10 seconds for the first message, then closes with the code of an invalid message.
const LATE_REGISTRATION = 9_000;
const SOCKET_HIGH_WATER = 256 * 1024;
const SOCKET_LOW_WATER = 128 * 1024;

interface MessageListener {
  (event: { readonly data: unknown }): void;
}
interface CloseListener {
  (event: { readonly code?: number }): void;
}

/** The part of a WebSocket that this package needs. */
export interface HubSocket {
  binaryType: string;
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: MessageListener): void;
  addEventListener(type: "close", listener: CloseListener): void;
  addEventListener(type: "open" | "error", listener: () => void): void;
}

export type HubSocketFactory = (url: string) => HubSocket;

export type HubCrypto = ICryptoInterface;

// The libp2p log lines can hold peer data, so this logger drops each line.
const silentLog: Logger = Object.assign(() => {}, {
  error: () => {},
  trace: () => {},
  enabled: false,
  newScope: () => silentLog,
});

export async function generateIdentity(): Promise<{ privateKey: string; peerId: string }> {
  const key = await generateKeyPair("Ed25519");
  return {
    privateKey: bytesToBase64(privateKeyToProtobuf(key)),
    peerId: peerIdFromPrivateKey(key).toString(),
  };
}

function restoreIdentity(privateKey: string): PrivateKey {
  try {
    const key = privateKeyFromProtobuf(base64ToBytes(privateKey));
    if (key.type === "Ed25519") return key;
  } catch {
    // The decoder error can hold a part of the key.
  }
  throw new Error("The identity key is not valid.");
}

const messageSize = (data: unknown) =>
  typeof data === "string"
    ? data.length * 2
    : data instanceof ArrayBuffer
      ? data.byteLength
      : MAX_BUFFERED_BYTES + 1;

/** An open socket. It keeps messages until a reader is set, and remembers its close code. */
export class OpenSocket {
  readonly socket: HubSocket;
  /** Gives the close code after the socket closed. */
  readonly closed: Promise<number | undefined>;
  private queued: unknown[] = [];
  private queuedBytes = 0;
  private reader: ((data: unknown) => void) | undefined;

  constructor(socket: HubSocket) {
    this.socket = socket;
    socket.binaryType = "arraybuffer";
    socket.addEventListener("error", () => {});
    this.closed = new Promise((resolve) => {
      socket.addEventListener("close", (event) => resolve(event.code));
    });
    socket.addEventListener("message", ({ data }) => {
      if (this.reader) return this.reader(data);
      this.queuedBytes += messageSize(data);
      if (this.queuedBytes > MAX_BUFFERED_BYTES) return socket.close();
      this.queued.push(data);
    });
  }

  read(reader: (data: unknown) => void) {
    this.reader = reader;
    while (this.queued.length > 0 && this.reader === reader) {
      const data = this.queued.shift();
      this.queuedBytes -= messageSize(data);
      reader(data);
    }
  }

  pause() {
    this.reader = undefined;
  }
}

/** Opens a socket, sends the first message, and waits until the hub is ready. */
export async function openSocket(
  url: string,
  registration: unknown,
  factory: HubSocketFactory,
  signal?: AbortSignal,
): Promise<OpenSocket> {
  if (signal?.aborted) throw new HubConnectError("unreachable", null);
  const startedAt = Date.now();
  const socket = factory(url);
  const open = new OpenSocket(socket);
  socket.addEventListener("open", () => socket.send(JSON.stringify(registration)));
  const waiting = new AbortController();
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new HubConnectError("unreachable", null));
      const deadline = setTimeout(fail, CONNECT_TIMEOUT);
      waiting.signal.addEventListener("abort", () => clearTimeout(deadline));
      signal?.addEventListener("abort", fail, { signal: waiting.signal });
      open.read((data) => {
        open.pause();
        if (data === '{"type":"ready"}') resolve();
        else reject(new HubConnectError("protocol", null));
      });
      void open.closed.then((code) =>
        reject(
          new HubConnectError(
            code === 1008 && Date.now() - startedAt >= LATE_REGISTRATION
              ? "unreachable"
              : failureForClose(code),
            code ?? null,
          ),
        ),
      );
    });
    return open;
  } catch (error) {
    socket.close();
    throw error;
  } finally {
    waiting.abort();
  }
}

class SocketStream extends AbstractMessageStream {
  private readonly socket: HubSocket;
  private drainTimer: ReturnType<typeof setTimeout> | undefined;

  constructor({ socket, closed }: OpenSocket) {
    super({
      log: silentLog,
      maxReadBufferLength: MAX_BUFFERED_BYTES,
      maxWriteBufferLength: MAX_BUFFERED_BYTES,
      maxMessageSize: 64 * 1024,
    });
    this.socket = socket;
    void closed.then(() => this.onTransportClosed(new Error("The hub connection is closed.")));
    this.addEventListener("close", () => {
      clearTimeout(this.drainTimer);
      socket.close();
    });
  }

  receive(data: unknown) {
    if (data instanceof ArrayBuffer) this.onData(new Uint8Array(data));
    else this.abort(new Error("The hub sent an invalid message."));
  }

  override sendData(data: Uint8ArrayList) {
    if (this.socket.readyState !== 1) throw new Error("The hub connection is closed.");
    if (this.socket.bufferedAmount > SOCKET_HIGH_WATER) {
      this.scheduleDrain();
      return { sentBytes: 0, canSendMore: false };
    }
    this.socket.send(data.subarray().slice());
    return { sentBytes: data.byteLength, canSendMore: true };
  }

  // A WebSocket has no event for a drained buffer.
  private scheduleDrain() {
    clearTimeout(this.drainTimer);
    this.drainTimer = setTimeout(() => {
      if (this.socket.bufferedAmount > SOCKET_LOW_WATER) this.scheduleDrain();
      else this.onMuxerDrain();
    }, 10);
  }

  override sendReset() {
    this.socket.close(1000);
  }
  override sendPause() {}
  override sendResume() {}
  override async close() {
    this.socket.close(1000);
    this.onTransportClosed();
  }
}

export interface SecureInput {
  readonly socket: OpenSocket;
  readonly privateKey: string;
  /** The key that the other side must prove. Without it, each Ed25519 key is accepted. */
  readonly remotePeer?: string;
  readonly initiator: boolean;
  readonly route: string;
  readonly crypto?: HubCrypto;
  readonly signal?: AbortSignal;
}

/** Runs the Noise handshake. `remotePeer` is the identity that the other side proved. */
export async function secureSocket(
  input: SecureInput,
): Promise<{ readonly wire: MessageStream; readonly remotePeer: string }> {
  const raw = new SocketStream(input.socket);
  try {
    return await handshake(input, raw);
  } catch (error) {
    raw.abort(new Error("The hub handshake failed."));
    throw error;
  }
}

/** The library keeps the promise of the first drain, so each later wait would end at once. */
const nextDrain = (wire: MessageStream) =>
  new Promise<void>((resolve, reject) => {
    if (wire.status !== "open") return reject(new Error("The hub connection is closed."));
    if (!wire.writableNeedsDrain) return resolve();
    const settled = new AbortController();
    const settle = (event: Event & { readonly error?: Error }) => {
      settled.abort();
      if (event.type === "drain") resolve();
      else reject(event.error ?? new Error("The hub connection is closed."));
    };
    wire.addEventListener("drain", settle, { signal: settled.signal });
    wire.addEventListener("close", settle, { signal: settled.signal });
  });

async function handshake(input: SecureInput, raw: SocketStream) {
  const privateKey = restoreIdentity(input.privateKey);
  const timeout = AbortSignal.timeout(CONNECT_TIMEOUT);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const encrypter = noise({
    crypto: input.crypto ?? pureJsCrypto,
    prologueBytes: new TextEncoder().encode(`${HUB_PROTOCOL}:${input.route}`),
  })({
    privateKey,
    peerId: peerIdFromPrivateKey(privateKey),
    logger: { forComponent: () => silentLog },
    // T3 frames run directly inside Noise, so no libp2p multiplexer exists.
    upgrader: { getStreamMuxers: () => new Map() } as Pick<Upgrader, "getStreamMuxers"> as Upgrader,
  });
  input.socket.read((data) => raw.receive(data));
  try {
    const options = {
      signal,
      skipStreamMuxerNegotiation: true,
      ...(input.remotePeer ? { remotePeer: peerIdFromString(input.remotePeer) } : {}),
    };
    const { connection, remotePeer } = await (input.initiator
      ? encrypter.secureOutbound(raw, options)
      : encrypter.secureInbound(raw, options));
    if (remotePeer.type !== "Ed25519") throw new Error("The identity key is not valid.");
    const wire = Object.assign(connection, { onDrain: () => nextDrain(connection) });
    return { wire, remotePeer: remotePeer.toString() };
  } catch (error) {
    const closed = raw.status !== "open" || signal.aborted;
    throw new HubConnectError(
      error instanceof Error && error.name === "UnexpectedPeerError"
        ? "wrong-pc"
        : closed
          ? "unreachable"
          : "protocol",
      null,
    );
  }
}
