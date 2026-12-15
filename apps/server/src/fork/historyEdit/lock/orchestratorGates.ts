import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ForkHistoryEditLock } from "./ForkHistoryEditLock.ts";
import { decideGate, type GateDecision } from "./gate.ts";

export { LOCKED_DETAIL as FORK_HISTORY_EDIT_LOCKED_DETAIL } from "./gate.ts";

const DEFERRED_EFFECT_TYPES = [
  "provider-turn.start",
  "provider-turn.restart",
  "provider-runtime.continue",
  "provider-turn.steer",
] as const;

export const forkHistoryEditGate = (
  lock: ForkHistoryEditLock["Service"],
  threadId: ThreadId,
  command: { readonly type: string; readonly creationSource?: string | undefined },
): Effect.Effect<GateDecision> =>
  Effect.map(lock.isLocked(threadId), (locked) =>
    decideGate({ locked, commandType: command.type, creationSource: command.creationSource }),
  );

// The outbox leaves turn-starting effects of a locked thread pending until the lock ends.
export const forkHistoryEditEffectFilter = (
  sql: SqlClient.SqlClient,
  locked: ReadonlySet<ThreadId>,
) =>
  locked.size === 0
    ? sql`1 = 1`
    : sql`NOT (candidate.effect_type IN ${sql.in(DEFERRED_EFFECT_TYPES)} AND candidate.thread_id IN ${sql.in([...locked])})`;
