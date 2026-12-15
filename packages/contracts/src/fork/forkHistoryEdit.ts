import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "../auth.ts";
import { NonNegativeInt, ThreadId } from "../baseSchemas.ts";
import { ProviderDriverKind } from "../providerInstance.ts";

export const FORK_HISTORY_EDIT_WS_METHODS = {
  status: "fork.historyEdit.status",
  enter: "fork.historyEdit.enter",
  heartbeat: "fork.historyEdit.heartbeat",
  leave: "fork.historyEdit.leave",
  load: "fork.historyEdit.load",
  entryText: "fork.historyEdit.entryText",
  validate: "fork.historyEdit.validate",
  save: "fork.historyEdit.save",
  backups: "fork.historyEdit.backups",
  restore: "fork.historyEdit.restore",
} as const;

const MAX_OPS = 5_000;
const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512));
const Token = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const BaseKey = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));

export const ForkHistoryOp = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("delete"),
    ids: Schema.Array(Id).check(Schema.isMinLength(1), Schema.isMaxLength(10_000)),
  }),
  Schema.Struct({
    kind: Schema.Literal("editText"),
    id: Id,
    block: NonNegativeInt,
    text: Schema.String.check(Schema.isMaxLength(1_000_000)),
  }),
  Schema.Struct({
    kind: Schema.Literal("trimOutput"),
    id: Id,
    head: NonNegativeInt,
    tail: NonNegativeInt,
  }),
]);
export type ForkHistoryOp = typeof ForkHistoryOp.Type;

const Ops = Schema.Array(ForkHistoryOp).check(Schema.isMaxLength(MAX_OPS));

export const ForkHistoryEntryKind = Schema.Literals([
  "user",
  "assistant",
  "tool",
  "reasoning",
  "system",
  "compaction",
  "other",
]);
export type ForkHistoryEntryKind = typeof ForkHistoryEntryKind.Type;

export const ForkHistoryLockReason = Schema.Literals([
  "beforeCompaction",
  "earlierSession",
  "handoff",
  "compactionMarker",
  "providerMeta",
]);
export type ForkHistoryLockReason = typeof ForkHistoryLockReason.Type;

export const ForkHistoryEntry = Schema.Struct({
  id: Schema.String,
  kind: ForkHistoryEntryKind,
  turn: NonNegativeInt,
  time: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  textChars: NonNegativeInt,
  textBlocks: Schema.Array(Schema.Struct({ index: NonNegativeInt, chars: NonNegativeInt })),
  tool: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      input: Schema.String,
      output: Schema.NullOr(Schema.String),
      outputChars: NonNegativeInt,
      isError: Schema.Boolean,
    }),
  ),
  deleteGroup: Schema.String,
  can: Schema.Struct({ delete: Schema.Boolean, editText: Schema.Boolean, trim: Schema.Boolean }),
  lock: Schema.NullOr(ForkHistoryLockReason),
  t3ItemIds: Schema.Array(Schema.String),
});
export type ForkHistoryEntry = typeof ForkHistoryEntry.Type;

export const ForkHistorySnapshot = Schema.Struct({
  driver: ProviderDriverKind,
  providerLabel: Schema.String,
  baseKey: Schema.String,
  entries: Schema.Array(ForkHistoryEntry),
  notes: Schema.Array(Schema.String),
});
export type ForkHistorySnapshot = typeof ForkHistorySnapshot.Type;

export const ForkHistoryIssue = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  entryId: Schema.optional(Schema.String),
});
export type ForkHistoryIssue = typeof ForkHistoryIssue.Type;

export const ForkHistoryValidation = Schema.Struct({
  errors: Schema.Array(ForkHistoryIssue),
  warnings: Schema.Array(ForkHistoryIssue),
});
export type ForkHistoryValidation = typeof ForkHistoryValidation.Type;

export const ForkHistoryBackup = Schema.Struct({
  id: Schema.String,
  driver: ProviderDriverKind,
  createdAt: Schema.String,
  bytes: NonNegativeInt,
  origin: Schema.Literals(["t3", "oldEditor"]),
});
export type ForkHistoryBackup = typeof ForkHistoryBackup.Type;

export const ForkHistoryBlockReason = Schema.Literals([
  "running",
  "queued",
  "request",
  "background",
  "subagents",
  "providerBusy",
]);
export type ForkHistoryBlockReason = typeof ForkHistoryBlockReason.Type;

export const ForkHistoryBlock = Schema.Struct({
  code: ForkHistoryBlockReason,
  detail: Schema.String,
});
export type ForkHistoryBlock = typeof ForkHistoryBlock.Type;

export const ForkHistoryStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("available"), providerLabel: Schema.String }),
  Schema.Struct({
    state: Schema.Literal("blocked"),
    providerLabel: Schema.String,
    reasons: Schema.Array(ForkHistoryBlock),
  }),
  Schema.Struct({
    state: Schema.Literal("unsupported"),
    providerLabel: Schema.String,
    reason: Schema.String,
  }),
  Schema.Struct({
    state: Schema.Literal("editing"),
    providerLabel: Schema.String,
    mine: Schema.Boolean,
    expiresAt: Schema.String,
    held: NonNegativeInt,
  }),
]);
export type ForkHistoryStatus = typeof ForkHistoryStatus.Type;

export const ForkHistoryStatusInput = Schema.Struct({
  threadId: ThreadId,
  token: Schema.optional(Token),
});
export type ForkHistoryStatusInput = typeof ForkHistoryStatusInput.Type;

export const ForkHistoryEnterInput = Schema.Struct({ threadId: ThreadId });
export type ForkHistoryEnterInput = typeof ForkHistoryEnterInput.Type;

export const ForkHistoryEnterResult = Schema.Struct({
  token: Schema.String,
  expiresAt: Schema.String,
  snapshot: ForkHistorySnapshot,
});
export type ForkHistoryEnterResult = typeof ForkHistoryEnterResult.Type;

export const ForkHistoryLeaseInput = Schema.Struct({ threadId: ThreadId, token: Token });
export type ForkHistoryLeaseInput = typeof ForkHistoryLeaseInput.Type;

export const ForkHistoryHeartbeatResult = Schema.Struct({ expiresAt: Schema.String });
export type ForkHistoryHeartbeatResult = typeof ForkHistoryHeartbeatResult.Type;

export const ForkHistoryEntryTextInput = Schema.Struct({
  threadId: ThreadId,
  token: Token,
  baseKey: BaseKey,
  id: Id,
  part: Schema.Literals(["text", "input", "output"]),
});
export type ForkHistoryEntryTextInput = typeof ForkHistoryEntryTextInput.Type;

export const ForkHistoryValidateInput = Schema.Struct({
  threadId: ThreadId,
  token: Token,
  baseKey: BaseKey,
  ops: Ops,
});
export type ForkHistoryValidateInput = typeof ForkHistoryValidateInput.Type;

export const ForkHistorySaveInput = ForkHistoryValidateInput;
export type ForkHistorySaveInput = typeof ForkHistorySaveInput.Type;

export const ForkHistorySaveResult = Schema.Struct({
  savedAt: Schema.String,
  backupId: Schema.String,
  hiddenCount: NonNegativeInt,
  editedCount: NonNegativeInt,
  unlinkedCount: NonNegativeInt,
  heldStarted: NonNegativeInt,
});
export type ForkHistorySaveResult = typeof ForkHistorySaveResult.Type;

export const ForkHistoryRestoreInput = Schema.Struct({
  threadId: ThreadId,
  token: Token,
  backupId: Id,
});
export type ForkHistoryRestoreInput = typeof ForkHistoryRestoreInput.Type;

export const ForkHistoryEditErrorCode = Schema.Literals([
  "unsupported",
  "blocked",
  "providerBusy",
  "notInEditMode",
  "stale",
  "changed",
  "invalid",
  "writeFailed",
  "verifyFailed",
  "noHistory",
  "badBackup",
]);
export type ForkHistoryEditErrorCode = typeof ForkHistoryEditErrorCode.Type;

export class ForkHistoryEditError extends Schema.TaggedError<ForkHistoryEditError>()(
  "ForkHistoryEditError",
  {
    code: ForkHistoryEditErrorCode,
    detail: Schema.String,
    issues: Schema.optional(Schema.Array(ForkHistoryIssue)),
    reasons: Schema.optional(Schema.Array(ForkHistoryBlock)),
    backup: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const error = Schema.Union([ForkHistoryEditError, EnvironmentAuthorizationError]);

const WsForkHistoryStatusRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.status, {
  payload: ForkHistoryStatusInput,
  success: ForkHistoryStatus,
  error,
});
const WsForkHistoryEnterRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.enter, {
  payload: ForkHistoryEnterInput,
  success: ForkHistoryEnterResult,
  error,
});
const WsForkHistoryHeartbeatRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.heartbeat, {
  payload: ForkHistoryLeaseInput,
  success: ForkHistoryHeartbeatResult,
  error,
});
const WsForkHistoryLeaveRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.leave, {
  payload: ForkHistoryLeaseInput,
  success: Schema.Void,
  error,
});
const WsForkHistoryLoadRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.load, {
  payload: ForkHistoryLeaseInput,
  success: ForkHistorySnapshot,
  error,
});
const WsForkHistoryEntryTextRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.entryText, {
  payload: ForkHistoryEntryTextInput,
  success: Schema.String,
  error,
});
const WsForkHistoryValidateRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.validate, {
  payload: ForkHistoryValidateInput,
  success: ForkHistoryValidation,
  error,
});
const WsForkHistorySaveRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.save, {
  payload: ForkHistorySaveInput,
  success: ForkHistorySaveResult,
  error,
});
const WsForkHistoryBackupsRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.backups, {
  payload: ForkHistoryLeaseInput,
  success: Schema.Array(ForkHistoryBackup),
  error,
});
const WsForkHistoryRestoreRpc = Rpc.make(FORK_HISTORY_EDIT_WS_METHODS.restore, {
  payload: ForkHistoryRestoreInput,
  success: ForkHistorySaveResult,
  error,
});

export const FORK_HISTORY_EDIT_RPCS = [
  WsForkHistoryStatusRpc,
  WsForkHistoryEnterRpc,
  WsForkHistoryHeartbeatRpc,
  WsForkHistoryLeaveRpc,
  WsForkHistoryLoadRpc,
  WsForkHistoryEntryTextRpc,
  WsForkHistoryValidateRpc,
  WsForkHistorySaveRpc,
  WsForkHistoryBackupsRpc,
  WsForkHistoryRestoreRpc,
] as const;
