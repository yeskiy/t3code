import { expect, it } from "vite-plus/test";

import { createPhoneKey } from "./createPhoneKey";

const memoryStore = (saved: string | null = null) => {
  const state = { saved, writes: 0, locked: false };
  return {
    state,
    getItemAsync: async () => {
      if (state.locked) throw new Error(`locked: ${state.saved}`);
      return state.saved;
    },
    setItemAsync: async (_name: string, value: string) => {
      state.saved = value;
      state.writes += 1;
    },
  };
};

it("makes one key for two calls at the same time, and keeps it after a restart", async () => {
  const store = memoryStore();
  const phoneKey = createPhoneKey(store);
  const [first, second] = await Promise.all([phoneKey(), phoneKey()]);
  expect(first).toBe(second);
  expect(await createPhoneKey(store)()).toBe(first);
  expect(store.state.writes).toBe(1);
});

it("makes no new key when the storage cannot be read, and reads again later", async () => {
  const store = memoryStore("saved-key");
  store.state.locked = true;
  const phoneKey = createPhoneKey(store);
  await expect(phoneKey()).rejects.toThrow(/^The key of this phone could not be read\.$/);
  store.state.locked = false;
  expect(await phoneKey()).toBe("saved-key");
  expect(store.state.writes).toBe(0);
});
