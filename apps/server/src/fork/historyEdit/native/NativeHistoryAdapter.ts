import type {
  ForkHistoryBackup,
  ForkHistoryEditError,
  ForkHistoryEntry,
  ForkHistoryIssue,
  ForkHistoryOp,
  ForkHistorySnapshot,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import type * as Result from "effect/Result";

export type HistoryEntry = ForkHistoryEntry;
export type HistorySnapshot = ForkHistorySnapshot;
export type HistoryOp = ForkHistoryOp;
export type Issue = ForkHistoryIssue;

export type Support =
  | { readonly level: "full" }
  | { readonly level: "none"; readonly reason: string };

export interface NativeContext {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly instanceId: ProviderInstanceId;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
}

export interface Loaded<S> {
  readonly snapshot: HistorySnapshot;
  readonly state: S;
}

// The part of an entry that a re-read after the write must show unchanged.
export interface ExpectedEntry {
  readonly id: string;
  readonly kind: HistoryEntry["kind"];
  readonly text: string | null;
  readonly textChars: number;
  readonly outputChars: number | null;
  readonly lock: HistoryEntry["lock"];
}

export interface Draft<S> {
  readonly state: S;
  readonly expected: ReadonlyArray<ExpectedEntry>;
}

export type BackupRef = ForkHistoryBackup;

export interface ProjectionPatch {
  readonly hiddenItemIds: ReadonlyArray<string>;
  readonly shownItemIds: ReadonlyArray<string>;
  readonly textUpdates: ReadonlyArray<{ readonly itemId: string; readonly text: string }>;
  readonly headRef: string | null | undefined;
  readonly nativeThreadRef: string | undefined;
  readonly turnRefRemaps: ReadonlyArray<{
    readonly providerTurnId: string;
    readonly nativeTurnRef: string | null;
  }>;
}

export interface WriteResult {
  readonly backup: BackupRef;
  readonly projection: ProjectionPatch;
}

export interface Validation {
  readonly errors: ReadonlyArray<Issue>;
  readonly warnings: ReadonlyArray<Issue>;
}

export interface NativeHistoryAdapter<S> {
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly support: (ctx: NativeContext) => Effect.Effect<Support>;
  readonly load: (ctx: NativeContext) => Effect.Effect<Loaded<S>, ForkHistoryEditError>;
  readonly fullText: (
    loaded: Loaded<S>,
    id: string,
    part: "text" | "input" | "output",
  ) => Effect.Effect<string, ForkHistoryEditError>;
  readonly apply: (
    loaded: Loaded<S>,
    ops: ReadonlyArray<HistoryOp>,
  ) => Result.Result<Draft<S>, ForkHistoryEditError>;
  readonly validate: (loaded: Loaded<S>, draft: Draft<S>) => Validation;
  readonly write: (
    ctx: NativeContext,
    loaded: Loaded<S>,
    draft: Draft<S>,
  ) => Effect.Effect<WriteResult, ForkHistoryEditError>;
  readonly backups: (
    ctx: NativeContext,
  ) => Effect.Effect<ReadonlyArray<BackupRef>, ForkHistoryEditError>;
  readonly restore: (
    ctx: NativeContext,
    backup: BackupRef,
  ) => Effect.Effect<WriteResult, ForkHistoryEditError>;
}

export const EMPTY_PATCH: ProjectionPatch = {
  hiddenItemIds: [],
  shownItemIds: [],
  textUpdates: [],
  headRef: undefined,
  nativeThreadRef: undefined,
  turnRefRemaps: [],
};

export const sameExpected = (
  a: ReadonlyArray<ExpectedEntry>,
  b: ReadonlyArray<ExpectedEntry>,
): boolean =>
  a.length === b.length &&
  a.every((entry, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      entry.id === other.id &&
      entry.kind === other.kind &&
      entry.text === other.text &&
      entry.textChars === other.textChars &&
      entry.outputChars === other.outputChars &&
      entry.lock === other.lock
    );
  });

export const expectedOf = (entries: ReadonlyArray<HistoryEntry>): ReadonlyArray<ExpectedEntry> =>
  entries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    text: entry.text,
    textChars: entry.textChars,
    outputChars: entry.tool?.outputChars ?? null,
    lock: entry.lock,
  }));
