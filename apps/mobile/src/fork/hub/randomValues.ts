import { getRandomValues } from "expo-crypto";

// Hermes has no `crypto.getRandomValues`, and the encryption reads it when it loads.
export function installRandomValues() {
  if (typeof globalThis.crypto?.getRandomValues === "function") return;
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: Object.assign(Object.create(globalThis.crypto ?? null), { getRandomValues }),
  });
}
