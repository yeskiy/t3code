import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { HubAuthError, HubSession } from "./hubAuth";

const STORAGE_KEY = "t3fork.hub.session";
const HOUR = 3_600_000;
const RENEWAL = 15 * 24 * HOUR;

const SavedSession = Schema.Struct({ ...HubSession.fields, savedAt: Schema.Number });
type SavedSession = typeof SavedSession.Type;
const readSaved = Schema.decodeUnknownOption(Schema.fromJsonString(SavedSession));

export type HubSessionState = "loading" | "signed-in" | "signed-out";

/** Tells when to ask for a new session. The clock can be wrong, so it never ends a session. */
export function hubSessionAction(
  now: number,
  { expiresAt, savedAt }: Pick<SavedSession, "expiresAt" | "savedAt">,
): "valid" | "renew" {
  const age = now - savedAt;
  if (age >= 0 && age < HOUR) return "valid";
  return age >= 0 && age < RENEWAL && Date.parse(expiresAt) - now >= RENEWAL ? "valid" : "renew";
}

export interface HubSessionParts {
  readonly store: {
    readonly getItemAsync: (name: string) => Promise<string | null>;
    readonly setItemAsync: (name: string, value: string) => Promise<void>;
    readonly deleteItemAsync: (name: string) => Promise<void>;
  };
  readonly renew: (session: string) => Promise<HubSession>;
  readonly now: () => number;
  readonly onState: (state: HubSessionState) => void;
}

/** The one hub session of this phone. Each change runs after the change before it. */
export function createHubSession({ store, renew, now, onState }: HubSessionParts) {
  const held: {
    current: SavedSession | null;
    loading: Promise<void> | null;
    renewal: Promise<void> | null;
    queue: Promise<void>;
  } = { current: null, loading: null, renewal: null, queue: Promise.resolve() };

  const enqueue = (change: () => Promise<void>) => {
    const result = held.queue.then(change);
    held.queue = result.catch(() => {});
    return result;
  };
  const report = () => onState(held.current ? "signed-in" : "signed-out");

  const load = () => {
    held.loading ??= enqueue(async () => {
      held.current ??= Option.getOrNull(readSaved(await store.getItemAsync(STORAGE_KEY)));
      report();
    }).catch(() => {
      held.loading = null;
      report();
    });
    return held.loading;
  };

  const save = (answer: HubSession, from?: SavedSession) =>
    enqueue(async () => {
      if (from && held.current !== from) return;
      const next = { ...answer, savedAt: now() };
      await store.setItemAsync(STORAGE_KEY, JSON.stringify(next)).catch(() => {
        throw new HubAuthError("storage");
      });
      held.current = next;
      report();
    });

  const clear = (from?: SavedSession) =>
    enqueue(async () => {
      if (from && held.current !== from) return;
      held.current = null;
      report();
      await store.deleteItemAsync(STORAGE_KEY);
    });

  const renewCurrent = async (used: SavedSession) => {
    try {
      await save(await renew(used.session), used);
    } catch (error) {
      if (error instanceof HubAuthError && error.failure === "refused") await clear(used);
    }
  };
  const startRenewal = (used: SavedSession) => {
    held.renewal ??= renewCurrent(used)
      .catch(() => {})
      .finally(() => {
        held.renewal = null;
      });
  };

  const token = async (): Promise<string | null> => {
    await load();
    if (!held.current) return null;
    if (hubSessionAction(now(), held.current) === "renew") startRenewal(held.current);
    return held.current.session;
  };

  return {
    /** Gives the session, or null when the user must sign in. A renewal runs beside it. */
    token,
    save: (answer: HubSession) => save(answer),
    clear: () => clear(),
    /** The hub refused this session. Gives a newer one, or null after it deleted this one. */
    async refused(session: string): Promise<string | null> {
      await held.renewal;
      if (held.current?.session === session) await clear(held.current).catch(() => {});
      return held.current?.session ?? null;
    },
  };
}
