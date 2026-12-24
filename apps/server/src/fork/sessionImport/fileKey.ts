import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import type { ForkSessionFileEntry } from "./discover.ts";
import { forkCompareInstanceIds } from "./instanceHomes.ts";

/** `<device>:<inode>` when the inode is above 0, else the real path. */
export const forkFileKey = (
  info: FileSystem.File.Info,
  realPath: string,
  platform: NodeJS.Platform,
): string =>
  Option.match(
    Option.filter(info.ino, (ino) => ino > 0n),
    {
      onSome: (ino) => `${info.dev}:${ino}`,
      onNone: () => `path:${platform === "win32" ? realPath.toLowerCase() : realPath}`,
    },
  );

export interface ForkMergedFile {
  readonly key: string;
  readonly provider: AgentSessionSource;
  readonly primary: ForkSessionFileEntry;
  readonly instances: ReadonlyArray<ForkSessionFileEntry>;
}

/** One row per physical file. A row lists each instance that sees the file once. */
export const forkMergeEntries = (
  entries: ReadonlyArray<ForkSessionFileEntry>,
): ReadonlyArray<ForkMergedFile> =>
  [
    ...entries
      .reduce((groups, entry) => {
        const key = `${entry.provider}\0${entry.key}`;
        return groups.set(key, [...(groups.get(key) ?? []), entry]);
      }, new Map<string, ReadonlyArray<ForkSessionFileEntry>>())
      .values(),
  ].map((group) => {
    const instances = [
      ...new Map(group.map((entry) => [entry.instanceId, entry] as const)).values(),
    ].toSorted((left, right) =>
      forkCompareInstanceIds(left.provider)(left.instanceId, right.instanceId),
    );
    return {
      key: instances[0]!.key,
      provider: instances[0]!.provider,
      primary: instances[0]!,
      instances,
    };
  });
