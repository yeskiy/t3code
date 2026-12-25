import { OpenSocket, type HubSocket } from "../src/secure.ts";

type Listener = (event: { readonly data: unknown; readonly code?: number }) => void;

class MemorySocket implements HubSocket {
  binaryType = "";
  readyState = 1;
  bufferedAmount = 0;
  deliver: (bytes: Uint8Array) => void = () => {};
  peer: MemorySocket | undefined;
  private readonly listeners = new Map<string, Listener[]>();

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: Parameters<Listener>[0]) {
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }

  send(data: string | Uint8Array<ArrayBuffer>) {
    if (typeof data !== "string") this.deliver(data.slice());
  }

  close() {
    [this, this.peer].forEach((socket) => {
      if (!socket || socket.readyState === 3) return;
      socket.readyState = 3;
      queueMicrotask(() => socket.emit("close", { data: null, code: 1000 }));
    });
  }
}

/** Changes the frames from the PC to the phone. It gives the frames to deliver. */
export type Attacker = (frame: Uint8Array) => ReadonlyArray<Uint8Array>;

/** Two connected sockets with an attacker between them, as a hacked hub is. */
export function socketPair() {
  const [phone, pc] = [new MemorySocket(), new MemorySocket()];
  const hub: { attack: Attacker } = { attack: (frame) => [frame] };
  phone.peer = pc;
  pc.peer = phone;
  phone.deliver = (bytes) => queueMicrotask(() => pc.emit("message", { data: bytes.buffer }));
  pc.deliver = (bytes) =>
    hub
      .attack(bytes)
      .forEach((frame) =>
        queueMicrotask(() => phone.emit("message", { data: frame.slice().buffer })),
      );
  return { phone: new OpenSocket(phone), pc: new OpenSocket(pc), hub };
}
