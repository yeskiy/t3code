// oxlint-disable-next-line effecttsgo/node-builtin-import -- a stable copy id needs a SHA-256 digest.
import * as NodeCrypto from "node:crypto";

import { ForkSessionImportError } from "@t3tools/contracts/forkSessionImport";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { forkClaudeProjectSlug } from "./claudeSlug.ts";
import { FORK_CLAUDE_SESSION_FILE_PATTERN } from "./discover.ts";

const SIDECAR_FOLDERS = ["subagents", "tool-results"] as const;

export interface ForkCopyResult {
  readonly filePath: string;
  readonly sessionId: string;
  /** True when an earlier import already wrote this copy. */
  readonly reused: boolean;
}

/** One stable UUID per source session and target project, so a second import finds the first. */
export const forkCopySessionId = (oldId: string, projectId: string): string =>
  ((hex) =>
    [
      hex.slice(0, 8),
      hex.slice(8, 12),
      `5${hex.slice(13, 16)}`,
      `${((Number.parseInt(hex[16]!, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}`,
      hex.slice(20, 32),
    ].join("-"))(
    NodeCrypto.createHash("sha256").update(`${oldId.toLowerCase()}\n${projectId}`).digest("hex"),
  );

const refuse = (message: string) => new ForkSessionImportError({ message });

const isInside = (path: Path.Path, root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative !== "" && !path.isAbsolute(relative) && relative.split(/[\\/]/)[0] !== "..";
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const forkReplaceSessionId = (text: string, oldId: string, newId: string): string =>
  text.replace(
    new RegExp(`("(?:sessionId|session_id)"\\s*:\\s*")${escapeRegExp(oldId)}(")`, "g"),
    `$1${newId}$2`,
  );

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const parseRecord = (line: string): Record<string, unknown> | null => {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
};

/** Moves each top-level `cwd` at or under the old cwd to the same tail under the target root. */
const moveCwd = (
  path: Path.Path,
  line: string,
  oldCwd: string | null,
  targetRoot: string,
): string => {
  if (oldCwd === null || !line.includes('"cwd"')) return line;
  const record = parseRecord(line);
  const cwd = record?.cwd;
  if (record === null || typeof cwd !== "string" || !isSameOrInsideProjectPath(oldCwd, cwd)) {
    return line;
  }
  const tail = path.relative(oldCwd, cwd);
  return JSON.stringify({ ...record, cwd: tail === "" ? targetRoot : path.join(targetRoot, tail) });
};

const realProjectsDir = Effect.fn("fork.sessionImport.realProjectsDir")(function* (
  configDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem
    .realPath(path.join(configDir, "projects"))
    .pipe(Effect.mapError(() => refuse("The Claude projects folder cannot be read.")));
});

const realInside = Effect.fn("fork.sessionImport.realInside")(function* (
  realRoot: string,
  target: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = yield* fileSystem.realPath(target).pipe(Effect.option);
  return Option.isSome(real) && isInside(path, realRoot, real.value);
});

/** Removes a copy that no thread uses. Never touches a file outside `<configDir>/projects`. */
export const forkRemoveClaudeCopy = Effect.fn("fork.sessionImport.removeClaudeCopy")(
  function* (input: {
    readonly configDir: string;
    readonly copy: Pick<ForkCopyResult, "filePath" | "sessionId">;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const realRoot = yield* realProjectsDir(input.configDir);
    const sidecar = path.join(path.dirname(input.copy.filePath), input.copy.sessionId);
    if (
      !FORK_CLAUDE_SESSION_FILE_PATTERN.test(path.basename(input.copy.filePath)) ||
      !(yield* realInside(realRoot, input.copy.filePath))
    ) {
      return yield* Effect.logWarning(
        "Refused to remove a session copy outside the projects folder",
        {
          filePath: input.copy.filePath,
        },
      );
    }
    yield* fileSystem.remove(input.copy.filePath);
    if (yield* realInside(realRoot, sidecar)) {
      yield* fileSystem.remove(sidecar, { recursive: true });
    }
  },
  (effect) =>
    effect.pipe(Effect.catch((error) => Effect.logWarning("Session copy removal failed", error))),
);

/** Copies a Claude session under a stable new id into the project folder of the target root. */
export const forkCopyClaudeSession = Effect.fn("fork.sessionImport.copyClaudeSession")(
  function* (input: {
    readonly sourcePath: string;
    readonly configDir: string;
    readonly oldCwd: string | null;
    readonly targetRoot: string;
    readonly projectId: string;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const realRoot = yield* realProjectsDir(input.configDir);
    const fileName = path.basename(input.sourcePath);
    if (!FORK_CLAUDE_SESSION_FILE_PATTERN.test(fileName)) {
      return yield* refuse("The session file name is not a session id.");
    }
    if (!(yield* realInside(realRoot, input.sourcePath))) {
      return yield* refuse("The session file is outside the Claude projects folder.");
    }
    const oldId = fileName.slice(0, -".jsonl".length);
    const sessionId = forkCopySessionId(oldId, input.projectId);
    const folder = path.join(input.configDir, "projects", forkClaudeProjectSlug(input.targetRoot));
    const filePath = path.join(folder, `${sessionId}.jsonl`);
    const text = yield* fileSystem
      .readFileString(input.sourcePath)
      .pipe(Effect.mapError(() => refuse("The session file cannot be read.")));
    const contents = forkReplaceSessionId(text, oldId, sessionId)
      .split("\n")
      .map((line) => moveCwd(path, line, input.oldCwd, input.targetRoot))
      .join("\n");
    yield* fileSystem
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.mapError(() => refuse("The project folder for the copy cannot be made.")));
    const written = yield* fileSystem.writeFileString(filePath, contents, { flag: "wx" }).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason._tag === "AlreadyExists",
        () => Effect.succeed(false),
      ),
      Effect.mapError(() => refuse("The copy cannot be written.")),
    );
    if (!written) {
      if (!(yield* realInside(realRoot, filePath))) {
        return yield* refuse(`A session file named ${sessionId}.jsonl already exists.`);
      }
      return { filePath, sessionId, reused: true } satisfies ForkCopyResult;
    }
    const copy = { filePath, sessionId, reused: false } satisfies ForkCopyResult;
    const sourceSidecar = path.join(path.dirname(input.sourcePath), oldId);
    yield* Effect.forEach(
      SIDECAR_FOLDERS,
      (name) =>
        Effect.gen(function* () {
          const from = path.join(sourceSidecar, name);
          if (!(yield* fileSystem.exists(from).pipe(Effect.orElseSucceed(() => false)))) return;
          if (!(yield* realInside(realRoot, from))) {
            return yield* refuse(`The ${name} folder is outside the Claude projects folder.`);
          }
          yield* fileSystem
            .copy(from, path.join(folder, sessionId, name), { overwrite: false })
            .pipe(Effect.mapError(() => refuse(`The ${name} folder cannot be copied.`)));
        }),
      { discard: true },
    ).pipe(Effect.tapError(() => forkRemoveClaudeCopy({ configDir: input.configDir, copy })));
    return copy;
  },
);
