import { ForkHistoryEditError, type ProviderDriverKind } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous hash names the backup folder.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type { BackupRef } from "./native/NativeHistoryAdapter.ts";

export const BACKUPS_KEPT = 20;

const BACKUP_ID = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-(\d{1,3}))?\.([a-z0-9]{1,12})$/;
const DRIVER = /^[a-zA-Z0-9_-]{1,64}$/;

const badBackup = (detail: string) => new ForkHistoryEditError({ code: "badBackup", detail });
const writeFailed = (detail: string) => new ForkHistoryEditError({ code: "writeFailed", detail });

// A folder name for a native id: a readable tail and a hash, never a path separator or "..".
export const safeSegment = (nativeId: string): string => {
  const tail = nativeId
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(-60)
    .replace(/^_+/, "");
  const hash = NodeCrypto.createHash("sha256").update(nativeId).digest("hex").slice(0, 16);
  return `${tail === "" ? "id" : tail}-${hash}`;
};

const stamp = (now: DateTime.Utc): string =>
  DateTime.formatIso(now)
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

const createdAtOf = (id: string): string | null => {
  const match = BACKUP_ID.exec(id);
  if (match === null) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`;
  return Option.isSome(DateTime.make(iso)) ? iso : null;
};

export interface BackupScope {
  readonly stateDir: string;
  readonly driver: ProviderDriverKind;
  readonly nativeId: string;
}

const backupDir = (path: Path.Path, scope: BackupScope): string | null =>
  DRIVER.test(scope.driver)
    ? path.join(
        scope.stateDir,
        "fork",
        "history-edit",
        "backups",
        scope.driver,
        safeSegment(scope.nativeId),
      )
    : null;

export const listBackups = Effect.fn("fork.historyEdit.listBackups")(function* (
  scope: BackupScope,
): Effect.fn.Return<ReadonlyArray<BackupRef>, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = backupDir(path, scope);
  if (dir === null) return [];
  const names = yield* fs
    .readDirectory(dir)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const dated = names.flatMap((name) => {
    const createdAt = createdAtOf(name);
    return createdAt === null ? [] : [{ name, createdAt }];
  });
  const refs = yield* Effect.forEach(dated, (entry) =>
    fs.stat(path.join(dir, entry.name)).pipe(
      Effect.map((info): BackupRef | null =>
        info.type === "File"
          ? {
              id: entry.name,
              driver: scope.driver,
              createdAt: entry.createdAt,
              bytes: Number(info.size),
              origin: "t3",
            }
          : null,
      ),
      Effect.orElseSucceed(() => null),
    ),
  );
  return refs
    .filter((ref): ref is BackupRef => ref !== null)
    .toSorted((a, b) => b.id.localeCompare(a.id));
});

const backupPath = Effect.fn("fork.historyEdit.backupPath")(function* (
  scope: BackupScope,
  id: string,
): Effect.fn.Return<string, ForkHistoryEditError, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  if (createdAtOf(id) === null) return yield* badBackup("The backup name is not valid.");
  const known = yield* listBackups(scope);
  if (!known.some((ref) => ref.id === id)) {
    return yield* badBackup("No backup with this name exists for this thread.");
  }
  const dir = backupDir(path, scope);
  const resolved = dir === null ? Option.none() : path.resolveWithin(dir, id);
  return Option.isSome(resolved)
    ? resolved.value
    : yield* badBackup("The backup path leaves the backup folder.");
});

export const readBackup = Effect.fn("fork.historyEdit.readBackup")(function* (
  scope: BackupScope,
  id: string,
): Effect.fn.Return<string, ForkHistoryEditError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const filePath = yield* backupPath(scope, id);
  return yield* fs
    .readFileString(filePath)
    .pipe(Effect.mapError(() => badBackup(`Backup ${id} cannot be read.`)));
});

// Writes one backup and removes the oldest ones beyond BACKUPS_KEPT.
export const writeBackup = Effect.fn("fork.historyEdit.writeBackup")(function* (
  scope: BackupScope & { readonly ext: string; readonly contents: string },
): Effect.fn.Return<BackupRef, ForkHistoryEditError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = backupDir(path, scope);
  if (dir === null) return yield* writeFailed("The backup folder name is not valid.");
  const base = stamp(yield* DateTime.now);
  const taken = new Set((yield* listBackups(scope)).map((ref) => ref.id));
  const id =
    Array.from({ length: taken.size + 1 }, (_, n) =>
      n === 0 ? `${base}.${scope.ext}` : `${base}-${n}.${scope.ext}`,
    ).find((candidate) => !taken.has(candidate)) ?? `${base}.${scope.ext}`;
  if (createdAtOf(id) === null) return yield* writeFailed("The backup name is not valid.");
  yield* fs.makeDirectory(dir, { recursive: true }).pipe(
    Effect.andThen(
      writeFileStringAtomically({ filePath: path.join(dir, id), contents: scope.contents }),
    ),
    Effect.mapError(() => writeFailed("The backup cannot be written. Nothing changed.")),
  );
  const all = yield* listBackups(scope);
  yield* Effect.forEach(
    all.slice(BACKUPS_KEPT),
    (ref) => fs.remove(path.join(dir, ref.id)).pipe(Effect.ignore),
    { discard: true },
  );
  return (
    all.find((ref) => ref.id === id) ?? {
      id,
      driver: scope.driver,
      createdAt: createdAtOf(id) ?? "",
      bytes: scope.contents.length,
      origin: "t3",
    }
  );
});
