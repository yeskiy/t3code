import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import { forkFileKey } from "./fileKey.ts";
import type { ForkInstanceSessionRoot } from "./instanceHomes.ts";

export const FORK_CLAUDE_SESSION_FILE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
const CODEX_ROLLOUT_FILE_PATTERN = /^rollout-.*\.jsonl(?:\.zst)?$/;
const DIRECTORY_CONCURRENCY = 8;

export interface ForkSessionFileEntry {
  readonly provider: AgentSessionSource;
  readonly instanceId: ProviderInstanceId;
  readonly homePath: string;
  readonly filePath: string;
  readonly key: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number | null;
}

/** A file or folder that discovery could not list. The catalog reports it as a cut. */
export interface ForkDiscoveryCut {
  readonly provider: AgentSessionSource;
  readonly instanceId: ProviderInstanceId;
  readonly reason: string;
}

export type ForkDiscoveryItem =
  | ({ readonly type: "file" } & ForkSessionFileEntry)
  | ({ readonly type: "cut" } & ForkDiscoveryCut);

type Found =
  | {
      readonly type: "file";
      readonly filePath: string;
      readonly realPath: string;
      readonly info: FileSystem.File.Info;
    }
  | { readonly type: "cut"; readonly reason: string };

interface WalkRule {
  readonly maxDepth: number;
  readonly accept: (name: string, depth: number) => boolean;
}

const isInside = (path: Path.Path, root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative.split(/[\\/]/)[0] !== "..");
};

const cutFor =
  (what: string) =>
  (error: PlatformError.PlatformError): ReadonlyArray<Found> =>
    error.reason._tag === "NotFound"
      ? []
      : [{ type: "cut", reason: `${what} could not be read (${error.reason._tag}).` }];

const walk: (
  realRoot: string,
  directory: string,
  depth: number,
  rule: WalkRule,
) => Effect.Effect<ReadonlyArray<Found>, never, FileSystem.FileSystem | Path.Path> = Effect.fn(
  "fork.sessionImport.walk",
)(function* (realRoot: string, directory: string, depth: number, rule: WalkRule) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const visit = (name: string) => {
    const entryPath = path.join(directory, name);
    return Effect.all([fileSystem.stat(entryPath), fileSystem.realPath(entryPath)]).pipe(
      Effect.flatMap(
        ([info, realPath]): Effect.Effect<
          ReadonlyArray<Found>,
          never,
          FileSystem.FileSystem | Path.Path
        > => {
          if (!isInside(path, realRoot, realPath)) {
            return Effect.succeed([
              { type: "cut", reason: "A link points outside the session folder." },
            ]);
          }
          if (info.type === "Directory" && depth < rule.maxDepth) {
            return walk(realRoot, entryPath, depth + 1, rule);
          }
          return Effect.succeed(
            info.type === "File" && rule.accept(name, depth)
              ? [{ type: "file", filePath: entryPath, realPath, info }]
              : [],
          );
        },
      ),
      Effect.catch((error) => Effect.succeed(cutFor("A session file")(error))),
    );
  };
  return yield* fileSystem.readDirectory(directory).pipe(
    Effect.flatMap((names) => Effect.forEach(names, visit, { concurrency: DIRECTORY_CONCURRENCY })),
    Effect.map((found) => found.flat()),
    Effect.catch((error) => Effect.succeed(cutFor("A session folder")(error))),
  );
});

const walkRoot = Effect.fn("fork.sessionImport.walkRoot")(function* (
  directory: string,
  rule: WalkRule,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(directory).pipe(
    Effect.flatMap((realRoot) => walk(realRoot, directory, 0, rule)),
    Effect.catch((error) => Effect.succeed(cutFor("A session folder")(error))),
  );
});

const rootWalks = (path: Path.Path, root: ForkInstanceSessionRoot) => {
  if (root.provider === "claudeAgent") {
    return [
      walkRoot(root.sessionsDir, {
        maxDepth: 1,
        accept: (name, depth) => depth === 1 && FORK_CLAUDE_SESSION_FILE_PATTERN.test(name),
      }),
    ];
  }
  if (root.provider === "codex") {
    const accept = (name: string) => CODEX_ROLLOUT_FILE_PATTERN.test(name);
    return [
      walkRoot(root.sessionsDir, { maxDepth: 3, accept }),
      walkRoot(path.join(root.homePath, "archived_sessions"), { maxDepth: 0, accept }),
    ];
  }
  return [walkRoot(root.sessionsDir, { maxDepth: 1, accept: (name) => name.endsWith(".jsonl") })];
};

const discoverRoot = Effect.fn("fork.sessionImport.discoverRoot")(function* (
  root: ForkInstanceSessionRoot,
) {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const found = yield* Effect.all(rootWalks(path, root));
  return found.flat().map((item): ForkDiscoveryItem =>
    item.type === "cut"
      ? {
          type: "cut",
          provider: root.provider,
          instanceId: root.instanceId,
          reason: item.reason,
        }
      : {
          type: "file",
          provider: root.provider,
          instanceId: root.instanceId,
          homePath: root.homePath,
          filePath: item.filePath,
          key: forkFileKey(item.info, item.realPath, platform),
          sizeBytes: Number(item.info.size),
          mtimeMs: Option.getOrNull(Option.map(item.info.mtime, (date) => date.getTime())),
        },
  );
});

/** Lists every session file of each root. No age, count, or size limit applies. */
export const forkDiscoverSessionFiles = (
  roots: ReadonlyArray<ForkInstanceSessionRoot>,
): Stream.Stream<ForkDiscoveryItem, never, FileSystem.FileSystem | Path.Path> =>
  Stream.fromIterable(roots).pipe(
    Stream.mapEffect(discoverRoot, { concurrency: 2 }),
    Stream.flatMap((items) => Stream.fromIterable(items)),
  );
