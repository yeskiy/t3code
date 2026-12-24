import type {
  AgentSessionImportSource,
  AgentSessionSource,
} from "@t3tools/contracts/agentSessions";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

/** A session file the user picked. An import reads it whatever its age or folder. */
export interface ForkPickedTranscript {
  readonly source: AgentSessionSource;
  readonly filePath: string;
  readonly cwd: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly homePath: string;
  readonly mtimeMs: number;
}

export interface ForkPickedOptions {
  readonly transcripts: ReadonlyArray<ForkPickedTranscript>;
  /** The user picked the target, so the scanner does not match the cwd against the root. */
  readonly skipRootMatch: true;
  readonly maxMessages?: number;
  readonly maxHistoryBytes?: number;
}

export const forkPickedCandidates = (picked: ReadonlyArray<ForkPickedTranscript>) =>
  picked.map((transcript) => ({
    cwd: transcript.cwd,
    source: transcript.source,
    providerInstanceId: transcript.providerInstanceId,
    homePath: transcript.homePath,
    threadCount: 1,
    lastActiveAtMs: transcript.mtimeMs,
    transcripts: [{ filePath: transcript.filePath, mtimeMs: transcript.mtimeMs }],
  }));

// The session id keeps two sessions apart when the file system reuses an inode.
const fileKey = (source: AgentSessionImportSource) =>
  source.inode === null || String(source.inode) === "0"
    ? null
    : `${source.device}:${source.inode}:${source.providerSessionId}`;

/** Instances that already hold each physical file in one import run. */
export const forkFileOwners = (completed: ReadonlyArray<AgentSessionImportSource>) =>
  new Map(
    completed.flatMap((source) =>
      fileKey(source) === null ? [] : [[fileKey(source)!, source.providerInstanceId] as const],
    ),
  );

/** True when another instance already imported this physical file. */
export const forkIsSecondCopy = (
  owners: ReadonlyMap<string, ProviderInstanceId>,
  source: AgentSessionImportSource,
): boolean =>
  ((key) => key !== null && owners.has(key) && owners.get(key) !== source.providerInstanceId)(
    fileKey(source),
  );

export const forkRecordFileOwner = (
  owners: Map<string, ProviderInstanceId>,
  source: AgentSessionImportSource,
): void => {
  const key = fileKey(source);
  if (key !== null && !owners.has(key)) owners.set(key, source.providerInstanceId);
};
