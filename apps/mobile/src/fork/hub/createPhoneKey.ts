const STORAGE_KEY = "t3fork.hub.phone-key";

interface KeyStore {
  readonly getItemAsync: (name: string) => Promise<string | null>;
  readonly setItemAsync: (name: string, value: string) => Promise<void>;
}

/** The one key of this phone. It rejects when the storage fails, because PCs refuse a new key. */
export function createPhoneKey(store: KeyStore): () => Promise<string> {
  const saved: { key: Promise<string> | null } = { key: null };
  const loadOrCreate = async () => {
    const stored = await store.getItemAsync(STORAGE_KEY);
    if (stored) return stored;
    const { generateIdentity } = await import("@t3tools/fork-hub-transport/secure");
    const { privateKey } = await generateIdentity();
    await store.setItemAsync(STORAGE_KEY, privateKey);
    return privateKey;
  };
  return () => {
    saved.key ??= loadOrCreate().catch(() => {
      saved.key = null;
      throw new Error("The key of this phone could not be read.");
    });
    return saved.key;
  };
}
