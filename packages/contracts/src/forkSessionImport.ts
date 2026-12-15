import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AgentSessionSource } from "./agentSessions.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const FORK_SESSION_IMPORT_WS_METHODS = {
  catalog: "fork.sessionImport.catalog",
  resolve: "fork.sessionImport.resolve",
  run: "fork.sessionImport.run",
} as const;

/** Why the details of a row are partial. The row still shows. */
export const ForkSessionRowDetail = Schema.Union([
  Schema.Struct({ type: Schema.Literal("read") }),
  Schema.Struct({ type: Schema.Literal("partial"), reason: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("unreadable"), reason: TrimmedNonEmptyString }),
]);
export type ForkSessionRowDetail = typeof ForkSessionRowDetail.Type;

export const ForkSessionRowInstance = Schema.Struct({
  instanceId: ProviderInstanceId,
  filePath: TrimmedNonEmptyString,
});

export const ForkSessionImportedThread = Schema.Struct({
  threadId: ThreadId,
  instanceId: ProviderInstanceId,
  projectId: ProjectId,
  deleted: Schema.Boolean,
});
export type ForkSessionImportedThread = typeof ForkSessionImportedThread.Type;

export const ForkSessionRow = Schema.Struct({
  key: TrimmedNonEmptyString,
  provider: AgentSessionSource,
  sessionId: TrimmedNonEmptyString,
  filePath: TrimmedNonEmptyString,
  title: Schema.String,
  firstPrompt: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  lastActiveAt: Schema.NullOr(IsoDateTime),
  sizeBytes: NonNegativeInt,
  messageCount: Schema.NullOr(NonNegativeInt),
  detail: ForkSessionRowDetail,
  instances: Schema.Array(ForkSessionRowInstance),
  imported: Schema.Array(ForkSessionImportedThread),
  suggestedProjectId: Schema.NullOr(ProjectId),
});
export type ForkSessionRow = typeof ForkSessionRow.Type;

export const ForkSessionCut = Schema.Struct({
  provider: AgentSessionSource,
  instanceId: ProviderInstanceId,
  reason: TrimmedNonEmptyString,
  count: NonNegativeInt,
});
export type ForkSessionCut = typeof ForkSessionCut.Type;

export const ForkSessionCatalogEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("rows"), rows: Schema.Array(ForkSessionRow) }),
  Schema.Struct({
    type: Schema.Literal("progress"),
    filesFound: NonNegativeInt,
    filesRead: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("done"),
    totalRows: NonNegativeInt,
    cuts: Schema.Array(ForkSessionCut),
    scannedAt: IsoDateTime,
  }),
]);
export type ForkSessionCatalogEvent = typeof ForkSessionCatalogEvent.Type;

export const ForkSessionCatalogInput = Schema.Struct({ refresh: Schema.optional(Schema.Boolean) });
export type ForkSessionCatalogInput = typeof ForkSessionCatalogInput.Type;

export const ForkSessionImportItem = Schema.Struct({
  key: TrimmedNonEmptyString,
  instanceId: ProviderInstanceId,
  projectId: Schema.NullOr(ProjectId),
});
export type ForkSessionImportItem = typeof ForkSessionImportItem.Type;

export const ForkSessionGuardVerdict = Schema.Union([
  Schema.Struct({ type: Schema.Literal("allowed") }),
  Schema.Struct({ type: Schema.Literal("refused"), message: TrimmedNonEmptyString }),
]);
export type ForkSessionGuardVerdict = typeof ForkSessionGuardVerdict.Type;

export const ForkSessionResolvedItem = Schema.Struct({
  key: TrimmedNonEmptyString,
  instanceId: ProviderInstanceId,
  projectId: Schema.NullOr(ProjectId),
  targetRoot: Schema.NullOr(Schema.String),
  mode: Schema.Literals(["in-place", "copy", "none"]),
  guard: ForkSessionGuardVerdict,
  problems: Schema.Array(TrimmedNonEmptyString),
  /** True when one of the problems stops the import. Other problems are notes. */
  blocked: Schema.Boolean,
});
export type ForkSessionResolvedItem = typeof ForkSessionResolvedItem.Type;

export const ForkSessionResolveInput = Schema.Struct({
  items: Schema.Array(ForkSessionImportItem),
});
export type ForkSessionResolveInput = typeof ForkSessionResolveInput.Type;
export const ForkSessionResolveResult = Schema.Struct({
  items: Schema.Array(ForkSessionResolvedItem),
});
export type ForkSessionResolveResult = typeof ForkSessionResolveResult.Type;

export const ForkSessionRunInput = Schema.Struct({
  items: Schema.Array(ForkSessionImportItem),
  /** The project roots the client saw, so a moved project stops the import. */
  expectedRoots: Schema.Record(ProjectId, TrimmedNonEmptyString),
});
export type ForkSessionRunInput = typeof ForkSessionRunInput.Type;

export const ForkSessionRunOutcome = Schema.Struct({
  key: TrimmedNonEmptyString,
  status: Schema.Literals(["imported", "already_imported", "refused", "failed"]),
  threadId: Schema.NullOr(ThreadId),
  copiedTo: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
});
export type ForkSessionRunOutcome = typeof ForkSessionRunOutcome.Type;

export const ForkSessionRunResult = Schema.Struct({
  outcomes: Schema.Array(ForkSessionRunOutcome),
});
export type ForkSessionRunResult = typeof ForkSessionRunResult.Type;

export class ForkSessionImportError extends Schema.TaggedError<ForkSessionImportError>()(
  "ForkSessionImportError",
  { message: Schema.String },
) {}

const error = Schema.Union([ForkSessionImportError, EnvironmentAuthorizationError]);

export const WsForkSessionCatalogRpc = Rpc.make(FORK_SESSION_IMPORT_WS_METHODS.catalog, {
  payload: ForkSessionCatalogInput,
  success: ForkSessionCatalogEvent,
  error,
  stream: true,
});
export const WsForkSessionResolveRpc = Rpc.make(FORK_SESSION_IMPORT_WS_METHODS.resolve, {
  payload: ForkSessionResolveInput,
  success: ForkSessionResolveResult,
  error,
});
export const WsForkSessionRunRpc = Rpc.make(FORK_SESSION_IMPORT_WS_METHODS.run, {
  payload: ForkSessionRunInput,
  success: ForkSessionRunResult,
  error,
});
