import type { MessageStream } from "@libp2p/interface";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { HubChannel, type HubStream } from "./channel.ts";
import {
  encodeFrame,
  FRAME_BYTES,
  FRAME_COST,
  FrameKind,
  jsonBytes,
  MAX_STREAMS,
  MAX_UNREAD_BYTES,
  readJson,
  STREAM_WINDOW,
  uint32Bytes,
} from "./protocol.ts";

/** An in-memory wire. `stalled` is a peer that takes no more data, and `dead` loses each frame. */
function wirePair() {
  const ends = [0, 1].map(() => {
    let push!: (bytes: Uint8Array | null) => void;
    let next = new Promise<Uint8Array | null>((resolve) => (push = resolve));
    const queue: Array<Promise<Uint8Array | null>> = [next];
    return {
      deliver(bytes: Uint8Array | null) {
        push(bytes);
        next = new Promise((resolve) => (push = resolve));
        queue.push(next);
      },
      async *read() {
        for (;;) {
          const bytes = await queue.shift()!;
          if (!bytes) throw new Error("closed");
          yield bytes;
        }
      },
    };
  });
  const state = { stalled: false, dead: false };
  const wire = (side: 0 | 1) =>
    ({
      send: (bytes: Uint8Array) => {
        if (!state.dead) ends[1 - side]!.deliver(bytes);
        return !state.stalled;
      },
      onDrain: () => new Promise(() => {}),
      abort: () => ends.forEach((end) => end.deliver(null)),
      [Symbol.asyncIterator]: () => ends[side]!.read(),
    }) as unknown as MessageStream;
  return { phone: wire(0), pc: wire(1), state };
}

function fixture() {
  const { phone, pc, state } = wirePair();
  const opened: HubStream[] = [];
  const arrived = Promise.withResolvers<HubStream>();
  const client = new HubChannel(phone);
  const server = new HubChannel(pc, async (stream) => {
    opened.push(stream);
    arrived.resolve(stream);
    await stream.head({ open: true });
  });
  return { client, server, wire: phone, state, opened, arrived: arrived.promise };
}

const readAll = async (stream: HubStream): Promise<Buffer> => {
  const parts: Uint8Array[] = [];
  for await (const { payload } of stream) parts.push(payload);
  return Buffer.concat(parts);
};

describe("hub streams", () => {
  it("carries more data than one window in both directions", async () => {
    const test = fixture();
    const phone = await test.client.open({});
    const pc = await test.arrived;
    expect(readJson((await phone.next()).value!.payload)).toEqual({ open: true });
    const bytes = new Uint8Array(STREAM_WINDOW * 3).map((_, index) => index % 251);
    for (const [from, to] of [
      [phone, pc],
      [pc, phone],
    ] as const) {
      const received = readAll(to);
      await from.write(bytes);
      await from.end();
      expect((await received).equals(bytes)).toBe(true);
    }
  });

  it("stops a writer at the window, and other streams continue", async () => {
    const test = fixture();
    const stream = await test.client.open({});
    await test.arrived;
    const blocked = expect(stream.write(new Uint8Array(STREAM_WINDOW * 2))).rejects.toThrow(
      "The hub stream was cancelled.",
    );
    const other = await test.client.open({});
    expect(readJson((await other.next()).value!.payload)).toEqual({ open: true });
    stream.cancel();
    await blocked;
  });

  it("keeps a complete answer when the PC stops the upload", async () => {
    const test = fixture();
    const phone = await test.client.open({});
    const pc = await test.arrived;
    const upload = expect(phone.write(new Uint8Array(STREAM_WINDOW * 2))).rejects.toThrow();
    await pc.write(new Uint8Array([7]));
    await pc.end();
    pc.cancel();
    await upload;
    await phone.next();
    expect((await phone.next()).value?.payload).toEqual(new Uint8Array([7]));
  });

  const data = (id: number, size: number) => encodeFrame(FrameKind.Data, id, new Uint8Array(size));
  const repeat = (count: number, make: (index: number) => Uint8Array) =>
    Array.from({ length: count }, (_, index) => make(index));
  const open = (id: number) => encodeFrame(FrameKind.Open, id, jsonBytes({}));

  it.each([
    [
      "more bytes than the window",
      () => [open(1), ...repeat(STREAM_WINDOW / FRAME_BYTES + 1, () => data(1, FRAME_BYTES))],
    ],
    ["many tiny frames", () => [open(1), ...repeat(STREAM_WINDOW / FRAME_COST, () => data(1, 1))]],
    [
      "a full window on too many streams",
      () =>
        repeat(MAX_UNREAD_BYTES / STREAM_WINDOW + 4, (index) => open(index + 1)).flatMap(
          (frame, index) => [frame, ...repeat(16, () => data(index + 1, FRAME_BYTES))],
        ),
    ],
    ["too many streams", () => repeat(MAX_STREAMS + 1, (index) => open(index + 1))],
    ["a stream number twice", () => [open(1), open(1)]],
    [
      "credit that it did not get",
      () => [open(1), encodeFrame(FrameKind.Credit, 1, uint32Bytes(STREAM_WINDOW))],
    ],
    ["data after the end", () => [open(1), encodeFrame(FrameKind.End, 1), data(1, 1)]],
  ])("closes the connection when a peer sends %s", async (_name, frames) => {
    const { phone, pc } = wirePair();
    const server = new HubChannel(pc, () => new Promise(() => {}));
    frames().forEach((frame) => phone.send(frame));
    await expect(server.done).rejects.toThrow(/hub/i);
    await expect(server.open({})).rejects.toThrow("The hub connection is closed.");
  });

  it("closes the connection when a peer asks for much and reads nothing", async () => {
    const { phone, pc, state } = wirePair();
    state.stalled = true;
    const server = new HubChannel(pc, async () => {
      throw new Error("refused");
    });
    repeat(50_000, (index) => open(index + 1)).forEach((frame) => phone.send(frame));
    await expect(server.done.then(() => "closed")).resolves.toBe("closed");
  });
});

describe("check of a connection", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps a connection that answers", async () => {
    const { client, server } = fixture();
    expect(await client.check()).toBe(true);
    expect(await server.check()).toBe(true);
    expect(await client.open({})).toBeDefined();
  });

  it("closes a connection that stays silent, and fails its streams", async () => {
    vi.useFakeTimers();
    const { client, state } = fixture();
    const stream = await client.open({});
    await stream.next();
    state.dead = true;
    const reading = expect(stream.next()).rejects.toThrow("closed");
    const check = client.check();
    expect(client.check()).toBe(check);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(stream.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(await check).toBe(false);
    await reading;
  });

  it("keeps a slow connection while its data arrives", async () => {
    vi.useFakeTimers();
    const { client, arrived, state } = fixture();
    const [stream, pcStream] = [await client.open({}), await arrived];
    state.dead = true;
    const check = client.check();
    await vi.advanceTimersByTimeAsync(0);
    state.dead = false;
    await Array.from({ length: 8 }).reduce<Promise<void>>(
      (before) =>
        before.then(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
          await pcStream.write(new Uint8Array(10));
        }),
      Promise.resolve(),
    );
    expect(stream.signal.aborted).toBe(false);
    client.close();
    expect(await check).toBe(false);
  });

  it("gives an upload more time to send the ping", async () => {
    vi.useFakeTimers();
    const { client, arrived, state } = fixture();
    const stream = await client.open({});
    await arrived;
    await stream.write(new Uint8Array(400_000));
    state.dead = true;
    const check = client.check();
    await vi.advanceTimersByTimeAsync(5_500);
    expect(stream.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(await check).toBe(false);
  });
});
