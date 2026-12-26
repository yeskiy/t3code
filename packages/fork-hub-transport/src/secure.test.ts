import { pureJsCrypto } from "@libp2p/noise";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { socketPair, type Attacker } from "../test/memory.testkit.ts";
import { HubChannel } from "./channel.ts";
import { generateIdentity, secureSocket, type HubCrypto } from "./secure.ts";

const route = "0123456789abcdef0123456789abcdef";

async function handshake(
  options: {
    readonly pinned?: string;
    readonly pcRoute?: string;
    readonly crypto?: HubCrypto;
  } = {},
) {
  const [phone, pc] = await Promise.all([generateIdentity(), generateIdentity()]);
  const sockets = socketPair();
  const [phoneSide, pcSide] = await Promise.allSettled([
    secureSocket({
      socket: sockets.phone,
      privateKey: phone.privateKey,
      remotePeer: options.pinned ?? pc.peerId,
      initiator: true,
      route,
      ...(options.crypto ? { crypto: options.crypto } : {}),
    }),
    secureSocket({
      socket: sockets.pc,
      privateKey: pc.privateKey,
      initiator: false,
      route: options.pcRoute ?? route,
    }),
  ]);
  return { phone, pc, phoneSide, pcSide, hub: sockets.hub, pcSocket: sockets.pc.socket };
}

describe("hub handshake", () => {
  it("gives each side the identity that the other side proved", async () => {
    const { phone, pc, phoneSide, pcSide } = await handshake();
    expect(phoneSide).toMatchObject({ value: { remotePeer: pc.peerId } });
    expect(pcSide).toMatchObject({ value: { remotePeer: phone.peerId } });
  });

  it("refuses a PC with another key", async () => {
    const other = await generateIdentity();
    const { phoneSide, pcSide } = await handshake({ pinned: other.peerId });
    expect(phoneSide).toMatchObject({ status: "rejected", reason: { failure: "wrong-pc" } });
    expect(String((phoneSide as PromiseRejectedResult).reason)).not.toContain(other.peerId);
    expect(pcSide.status).toBe("rejected");
  });

  it("refuses another route", async () => {
    const { phoneSide, pcSide } = await handshake({ pcRoute: "f".repeat(32) });
    expect(phoneSide).toMatchObject({ status: "rejected", reason: { failure: "protocol" } });
    expect(pcSide.status).toBe("rejected");
  });

  it("refuses an invalid identity key without showing it", async () => {
    const { phone } = socketPair();
    await expect(
      secureSocket({ socket: phone, privateKey: "c2VjcmV0", initiator: true, route }),
    ).rejects.toThrow(/^The identity key is not valid\.$/);
    expect(phone.socket.readyState).toBe(3);
  });

  it("uses the cipher of the caller", async () => {
    let opened = 0;
    const { phoneSide } = await handshake({
      crypto: {
        ...pureJsCrypto,
        chaCha20Poly1305Decrypt: (...input) => {
          opened += 1;
          return pureJsCrypto.chaCha20Poly1305Decrypt(...input);
        },
      },
    });
    expect(phoneSide.status).toBe("fulfilled");
    expect(opened).toBeGreaterThan(0);
  });
});

it("waits for a slow socket each time that its buffer is full", async () => {
  const { pcSide, pcSocket } = await handshake();
  if (pcSide.status !== "fulfilled") throw pcSide.reason;
  const { wire } = pcSide.value;
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const drained: number[] = [];
  const fill = (bufferedAmount: number) => Object.assign(pcSocket, { bufferedAmount });
  const send = (round: number) => {
    fill(1024 * 1024);
    expect(wire.send(new Uint8Array(1024))).toBe(false);
    return wire.onDrain().then(() => drained.push(round));
  };
  void send(1);
  await vi.advanceTimersByTimeAsync(100);
  fill(0);
  await vi.advanceTimersByTimeAsync(100);
  expect(drained).toEqual([1]);
  const second = send(2);
  await vi.advanceTimersByTimeAsync(100);
  expect(drained).toEqual([1]);
  wire.abort(new Error("closed"));
  await expect(second).rejects.toThrow("closed");
  await expect(wire.onDrain()).rejects.toThrow("The hub connection is closed.");
});

describe("a hacked hub", () => {
  const held: { frame: Uint8Array | null } = { frame: null };
  const attacks: ReadonlyArray<readonly [string, Attacker]> = [
    [
      "changes one bit",
      (frame) => [frame.map((byte, index) => (index === frame.length - 20 ? byte ^ 1 : byte))],
    ],
    ["repeats a message", (frame) => [frame, frame]],
    ["drops a message", (frame) => (frame.length > 1000 ? [] : [frame])],
    [
      "swaps two messages",
      (frame) => {
        const first = held.frame;
        held.frame = first ? null : frame;
        return first ? [frame, first] : [];
      },
    ],
    ["adds its own message", (frame) => [new Uint8Array([0, 20, ...new Uint8Array(20)]), frame]],
  ];

  it.each(attacks)(
    "ends the connection when the hub %s, and the changed data does not arrive",
    async (_name, attack) => {
      const { phoneSide, pcSide, hub } = await handshake();
      if (phoneSide.status !== "fulfilled" || pcSide.status !== "fulfilled")
        throw new Error("The handshake failed.");
      const phone = new HubChannel(phoneSide.value.wire);
      const pc = new HubChannel(pcSide.value.wire, async (stream) => {
        await stream.write(new Uint8Array(2000).fill(1));
        await stream.write(new Uint8Array(20).fill(2));
        await stream.write(new Uint8Array(20).fill(3));
        await stream.end();
      });
      hub.attack = attack;
      const stream = await phone.open({});
      const received: number[] = [];
      const reading = (async () => {
        for await (const { payload } of stream) received.push(payload[0]!);
      })();
      await expect(reading).rejects.toThrow("The hub connection is closed.");
      await expect(phone.done).rejects.toThrow();
      expect([[], [1]]).toContainEqual(received);
      await pc.done.catch(() => {});
      await expect(pc.open({})).rejects.toThrow("The hub connection is closed.");
    },
  );

  it("cannot shorten an answer without an error", async () => {
    const { phoneSide, pcSide } = await handshake();
    if (phoneSide.status !== "fulfilled" || pcSide.status !== "fulfilled")
      throw new Error("The handshake failed.");
    const phone = new HubChannel(phoneSide.value.wire);
    const pc = new HubChannel(pcSide.value.wire, async (stream) => {
      await stream.write(new Uint8Array(10));
      pc.close();
    });
    const stream = await phone.open({});
    await expect(
      (async () => {
        for await (const _frame of stream);
      })(),
    ).rejects.toThrow("The hub connection is closed.");
  });
});
