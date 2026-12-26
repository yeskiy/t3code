// oxlint-disable effecttsgo/global-timers -- The check of a connection waits outside Effect.
// Adapted from njzydark/t3code (MIT). See NOTICE.md.
import type { MessageStream } from "@libp2p/interface";

import {
  encodeFrame,
  FRAME_BYTES,
  FRAME_COST,
  FrameDecoder,
  FrameKind,
  jsonBytes,
  MAX_STREAMS,
  MAX_UNREAD_BYTES,
  MAX_UNSENT_BYTES,
  readJson,
  readUint32,
  STREAM_WINDOW,
  uint32Bytes,
} from "./protocol.ts";

class AsyncQueue<T> {
  private values: T[] = [];
  private waiting: PromiseWithResolvers<IteratorResult<T>> | undefined;
  private ended = false;
  private error: Error | undefined;

  push(value: T) {
    const waiting = this.waiting;
    this.waiting = undefined;
    if (waiting) waiting.resolve({ value, done: false });
    else this.values.push(value);
  }

  end(error?: Error) {
    if (this.ended) return;
    this.ended = true;
    this.error = error;
    if (error) this.waiting?.reject(error);
    else this.waiting?.resolve({ value: undefined, done: true });
    this.waiting = undefined;
  }

  clear() {
    this.values = [];
  }

  async next(): Promise<IteratorResult<T>> {
    const value = this.values.shift();
    if (value !== undefined) return { value, done: false };
    if (this.error) throw this.error;
    if (this.ended) return { value: undefined, done: true };
    if (this.waiting) throw new Error("Two readers use the same hub stream.");
    this.waiting = withResolvers();
    return this.waiting.promise;
  }
}

// Hermes does not have Promise.withResolvers in each version.
function withResolvers<T>(): PromiseWithResolvers<T> {
  let resolve!: PromiseWithResolvers<T>["resolve"];
  let reject!: PromiseWithResolvers<T>["reject"];
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  return { promise, resolve, reject };
}

const CHECK_TURN = 500;
const SILENT_TURNS = 5;
const SILENT_TURNS_UPLOAD = 12;

export interface StreamFrame {
  readonly kind: FrameKind;
  readonly payload: Uint8Array;
}

const cost = (payload: Uint8Array) => payload.length + FRAME_COST;

export class HubStream {
  readonly id: number;
  private readonly channel: HubChannel;
  private readonly incoming = new AsyncQueue<StreamFrame>();
  private readonly abortController = new AbortController();
  readonly signal = this.abortController.signal;
  private sendCredit = STREAM_WINDOW;
  private receiveCredit = STREAM_WINDOW;
  private unread = 0;
  private owedCredit = 0;
  private creditWaiter: PromiseWithResolvers<void> | undefined;
  private localEnded = false;
  private remoteEnded = false;
  private failure: Error | undefined;

  constructor(id: number, channel: HubChannel) {
    this.id = id;
    this.channel = channel;
  }

  /** More bytes are on their way than a reader leaves without a credit frame. */
  get uploading() {
    return STREAM_WINDOW - this.sendCredit > STREAM_WINDOW / 4;
  }

  /** An error from here closes the connection, because the peer broke the protocol. */
  receive(kind: FrameKind, payload: Uint8Array) {
    if (kind === FrameKind.Credit) {
      const count = readUint32(payload);
      if (count === 0 || this.sendCredit + count > STREAM_WINDOW)
        throw new Error("Invalid hub stream credit.");
      this.sendCredit += count;
      this.creditWaiter?.resolve();
      this.creditWaiter = undefined;
      return;
    }
    if (kind === FrameKind.Reset) {
      this.fail(new Error("The other side cancelled the hub stream."), this.remoteEnded);
      return;
    }
    if (this.remoteEnded) throw new Error("Hub data arrived after the end of the stream.");
    if (kind === FrameKind.End) {
      this.remoteEnded = true;
      this.incoming.end();
      this.release();
      return;
    }
    this.receiveCredit -= cost(payload);
    if (this.receiveCredit < 0) throw new Error("The hub stream window was exceeded.");
    this.unread += cost(payload);
    this.channel.countUnread(cost(payload));
    this.incoming.push({ kind, payload });
  }

  async next(): Promise<IteratorResult<StreamFrame>> {
    const result = await this.incoming.next();
    if (result.done || this.failure) return result;
    const read = cost(result.value.payload);
    this.countRead(read);
    this.owedCredit += read;
    // A quarter of the window at a time keeps the number of encrypted credit frames low.
    if (!this.remoteEnded && this.owedCredit >= STREAM_WINDOW / 4) {
      const credit = uint32Bytes(this.owedCredit);
      this.receiveCredit += this.owedCredit;
      this.owedCredit = 0;
      await this.channel.send(FrameKind.Credit, this.id, credit);
    }
    return result;
  }

  [Symbol.asyncIterator]() {
    return this;
  }

  async send(kind: FrameKind, payload: Uint8Array) {
    while (!this.failure && !this.localEnded && this.sendCredit < cost(payload)) {
      if (this.creditWaiter) throw new Error("Two writers use the same hub stream.");
      this.creditWaiter = withResolvers();
      await this.creditWaiter.promise;
    }
    if (this.failure) throw this.failure;
    if (this.localEnded) throw new Error("The hub stream is closed for writing.");
    this.sendCredit -= cost(payload);
    await this.channel.send(kind, this.id, payload);
  }

  async write(bytes: Uint8Array) {
    for (let offset = 0; offset < bytes.length; offset += FRAME_BYTES)
      await this.send(FrameKind.Data, bytes.subarray(offset, offset + FRAME_BYTES));
  }

  async head(value: unknown) {
    await this.send(FrameKind.Head, jsonBytes(value));
  }

  async end() {
    if (this.localEnded || this.failure) return;
    this.localEnded = true;
    await this.channel.send(FrameKind.End, this.id);
    this.release();
  }

  /** Stops both directions, unless both already ended. */
  cancel(error: Error = new Error("The hub stream was cancelled.")) {
    if (this.failure || (this.localEnded && this.remoteEnded)) return;
    void this.channel.send(FrameKind.Reset, this.id).catch(() => {});
    this.fail(error);
  }

  /** Data that arrived complete before a reset stays readable with `keepReceived`. */
  fail(error: Error, keepReceived = false) {
    if (this.failure) return;
    this.failure = error;
    this.abortController.abort(error);
    if (!keepReceived) this.incoming.clear();
    this.incoming.end(error);
    this.creditWaiter?.reject(error);
    this.creditWaiter = undefined;
    this.forget();
  }

  private countRead(bytes: number) {
    const counted = Math.min(bytes, this.unread);
    this.unread -= counted;
    this.channel.countUnread(-counted);
  }

  private release() {
    if (this.localEnded && this.remoteEnded) this.forget();
  }

  private forget() {
    this.countRead(this.unread);
    this.channel.remove(this.id);
  }
}

/** The connection ended before it could take a new stream, so nothing of the stream was sent. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- The client catches this error outside Effect.
export class HubChannelClosedError extends Error {
  constructor() {
    super("The hub connection is closed.");
  }
}

export type OpenHandler = (stream: HubStream, metadata: unknown) => Promise<void>;

export class HubChannel {
  private readonly wire: MessageStream;
  private readonly onOpen: OpenHandler | undefined;
  private readonly streams = new Map<number, HubStream>();
  private nextId = 1;
  private unread = 0;
  private unsent = 0;
  private writing: Promise<void> = Promise.resolve();
  private closed = false;
  private received = 0;
  private lastPing = 0;
  private checking: { readonly result: Promise<boolean>; readonly answer: () => void } | undefined;
  /** Ends when the connection ends, and rejects if the peer broke the protocol. */
  readonly done: Promise<void>;

  constructor(wire: MessageStream, onOpen?: OpenHandler) {
    this.wire = wire;
    this.onOpen = onOpen;
    this.done = this.read();
    void this.done.catch(() => {});
  }

  async open(metadata: unknown): Promise<HubStream> {
    if (this.closed) throw new HubChannelClosedError();
    if (this.streams.size >= MAX_STREAMS || this.nextId > 0xffffffff)
      throw new Error("Too many hub streams are open.");
    const payload = jsonBytes(metadata);
    if (payload.length > FRAME_BYTES) throw new Error("The hub request head is too large.");
    const stream = new HubStream(this.nextId++, this);
    this.streams.set(stream.id, stream);
    try {
      await this.send(FrameKind.Open, stream.id, payload);
    } catch {
      this.close();
      throw new HubChannelClosedError();
    }
    return stream;
  }

  remove(id: number) {
    this.streams.delete(id);
  }

  countUnread(bytes: number) {
    this.unread += bytes;
    if (this.unread > MAX_UNREAD_BYTES)
      throw new Error("Too much hub data waits for a slow reader.");
  }

  send(kind: FrameKind, id: number, payload?: Uint8Array): Promise<void> {
    if (this.closed) return Promise.reject(new Error("The hub connection is closed."));
    const frame = encodeFrame(kind, id, payload);
    const size = cost(frame);
    this.unsent += size;
    if (this.unsent > MAX_UNSENT_BYTES) {
      this.close();
      return Promise.reject(new Error("The other side reads the hub connection too slowly."));
    }
    const operation = this.writing.then(async () => {
      try {
        if (this.closed) throw new Error("The hub connection is closed.");
        if (!this.wire.send(frame)) await this.wire.onDrain();
      } finally {
        this.unsent -= size;
      }
    });
    this.writing = operation.catch(() => {});
    return operation;
  }

  /** Asks the other side for an answer, and closes the connection if it stays silent. */
  check(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    if (this.checking) return this.checking.result;
    const { promise, resolve } = withResolvers<void>();
    const result = this.awaitAnswer(promise).finally(() => {
      this.checking = undefined;
    });
    this.checking = { result, answer: resolve };
    this.lastPing += 1;
    void this.send(FrameKind.Ping, this.lastPing).catch(() => {});
    return result;
  }

  // Short turns let data that waits behind a busy thread arrive before the next count.
  private async awaitAnswer(answer: Promise<void>, silent = 0): Promise<boolean> {
    const { received } = this;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = await Promise.race([
      answer.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), CHECK_TURN);
      }),
    ]);
    clearTimeout(timer);
    if (answered || this.closed) return !this.closed;
    if (this.received !== received) return this.awaitAnswer(answer);
    // An upload on a slow network can hold the ping back.
    const uploading = [...this.streams.values()].some((stream) => stream.uploading);
    if (silent + 1 < (uploading ? SILENT_TURNS_UPLOAD : SILENT_TURNS))
      return this.awaitAnswer(answer, silent + 1);
    this.close();
    return false;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.checking?.answer();
    [...this.streams.values()].forEach((stream) =>
      stream.fail(new Error("The hub connection is closed.")),
    );
    this.wire.abort(new Error("The hub connection is closed."));
  }

  private async read() {
    const decoder = new FrameDecoder();
    let lastOpenedId = 0;
    try {
      for await (const chunk of this.wire) {
        this.received += 1;
        for (const { kind, id, payload } of decoder.push(chunk.subarray())) {
          if (this.closed) return;
          if (kind === FrameKind.Ping) {
            void this.send(FrameKind.Pong, id).catch(() => {});
            continue;
          }
          if (kind === FrameKind.Pong) {
            if (id === this.lastPing) this.checking?.answer();
            continue;
          }
          if (kind !== FrameKind.Open) {
            // A frame for an unknown stream is late data of a cancelled stream.
            this.streams.get(id)?.receive(kind, payload);
            continue;
          }
          if (!this.onOpen || id <= lastOpenedId || this.streams.size >= MAX_STREAMS)
            throw new Error("Invalid hub stream.");
          lastOpenedId = id;
          const metadata = readJson(payload);
          const stream = new HubStream(id, this);
          this.streams.set(id, stream);
          void this.onOpen(stream, metadata).catch(() => stream.cancel());
        }
      }
    } finally {
      this.close();
    }
  }
}
