// oxlint-disable effecttsgo/node-builtin-import -- the test compares file hashes with node:crypto.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { forkClaudeProjectSlug } from "./claudeSlug.ts";
import { forkCopyClaudeSession, forkCopySessionId, forkRemoveClaudeCopy } from "./copySession.ts";
import { FORK_CLAUDE_SESSION_FILE_PATTERN } from "./discover.ts";
import { SESSION_ID, jsonl, makeTempDir, writeFixture } from "./sessionImport.testkit.ts";

const projectId = "project-b";

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const fixture = Effect.fn("copySession.test.fixture")(function* () {
  const path = yield* Path.Path;
  const tmp = yield* makeTempDir();
  const configDir = path.join(tmp, "claude");
  const oldCwd = path.join(tmp, "a");
  const targetRoot = path.join(tmp, "b");
  const sourceFolder = path.join(configDir, "projects", forkClaudeProjectSlug(oldCwd));
  const records = [
    { type: "user", cwd: oldCwd, sessionId: SESSION_ID, message: { role: "user", content: "Hi" } },
    { type: "assistant", cwd: path.join(oldCwd, "pkg"), session_id: SESSION_ID },
    { type: "system", cwd: path.join(tmp, "elsewhere"), sessionId: SESSION_ID },
    { type: "summary", text: `mentions ${SESSION_ID} in text` },
  ];
  const sourcePath = writeFixture(path.join(sourceFolder, `${SESSION_ID}.jsonl`), jsonl(records));
  return { path, tmp, configDir, oldCwd, targetRoot, sourceFolder, sourcePath, records };
});

it.layer(NodeServices.layer)("forkCopyClaudeSession", (it) => {
  it.effect("writes a copy with a new id and moved cwd values, and keeps the original", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { path, tmp, configDir, oldCwd, targetRoot, sourceFolder, sourcePath, records } =
        yield* fixture();
      const before = sha256(yield* fileSystem.readFile(sourcePath));
      writeFixture(path.join(sourceFolder, SESSION_ID, "subagents", "agent-1.jsonl"), "{}\n");
      writeFixture(path.join(sourceFolder, SESSION_ID, "tool-results", "r1.txt"), "output");

      const copy = yield* forkCopyClaudeSession({
        sourcePath,
        configDir,
        oldCwd,
        targetRoot,
        projectId,
      });

      expect(copy.sessionId).not.toBe(SESSION_ID);
      expect(FORK_CLAUDE_SESSION_FILE_PATTERN.test(`${copy.sessionId}.jsonl`)).toBe(true);
      expect(copy.filePath).toBe(
        path.join(
          configDir,
          "projects",
          forkClaudeProjectSlug(targetRoot),
          `${copy.sessionId}.jsonl`,
        ),
      );
      expect(yield* fileSystem.readFileString(copy.filePath)).toBe(
        jsonl([
          { ...records[0], cwd: targetRoot, sessionId: copy.sessionId },
          { ...records[1], cwd: path.join(targetRoot, "pkg"), session_id: copy.sessionId },
          { ...records[2], cwd: path.join(tmp, "elsewhere"), sessionId: copy.sessionId },
          records[3],
        ]),
      );
      expect(sha256(yield* fileSystem.readFile(sourcePath))).toBe(before);
      const copiedSidecar = path.join(path.dirname(copy.filePath), copy.sessionId);
      expect(
        yield* fileSystem.readFileString(path.join(copiedSidecar, "subagents", "agent-1.jsonl")),
      ).toBe("{}\n");
      expect(
        yield* fileSystem.readFileString(path.join(copiedSidecar, "tool-results", "r1.txt")),
      ).toBe("output");
    }).pipe(Effect.scoped),
  );

  it.effect("derives one stable copy id per session and project", () =>
    Effect.sync(() => {
      const id = forkCopySessionId(SESSION_ID, projectId);
      expect(id).toBe(forkCopySessionId(SESSION_ID.toUpperCase(), projectId));
      expect(id).not.toBe(forkCopySessionId(SESSION_ID, "project-c"));
      expect(id).not.toBe(SESSION_ID);
      expect(FORK_CLAUDE_SESSION_FILE_PATTERN.test(`${id}.jsonl`)).toBe(true);
    }),
  );

  it.effect("reuses an earlier copy and never overwrites it", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { configDir, oldCwd, targetRoot, sourcePath } = yield* fixture();
      const copy = forkCopyClaudeSession({ sourcePath, configDir, oldCwd, targetRoot, projectId });
      const first = yield* copy;
      expect(first.reused).toBe(false);
      yield* fileSystem.writeFileString(first.filePath, "kept");
      expect(yield* copy).toEqual({ ...first, reused: true });
      expect(yield* fileSystem.readFileString(first.filePath)).toBe("kept");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a source outside the projects folder", () =>
    Effect.gen(function* () {
      const { path, tmp, configDir, oldCwd, targetRoot } = yield* fixture();
      const outside = writeFixture(path.join(tmp, "outside", `${SESSION_ID}.jsonl`), "{}\n");
      const error = yield* forkCopyClaudeSession({
        sourcePath: outside,
        configDir,
        oldCwd,
        targetRoot,
        projectId,
      }).pipe(Effect.flip);
      expect(error.message).toBe("The session file is outside the Claude projects folder.");
    }).pipe(Effect.scoped),
  );

  it.effect("removes a copy and its folder, and refuses a path outside the projects folder", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { path, tmp, configDir, oldCwd, targetRoot, sourceFolder, sourcePath } =
        yield* fixture();
      writeFixture(path.join(sourceFolder, SESSION_ID, "subagents", "agent-1.jsonl"), "{}\n");
      const copy = yield* forkCopyClaudeSession({
        sourcePath,
        configDir,
        oldCwd,
        targetRoot,
        projectId,
      });
      const outside = writeFixture(path.join(tmp, "outside", `${SESSION_ID}.jsonl`), "{}\n");

      yield* forkRemoveClaudeCopy({
        configDir,
        copy: { filePath: outside, sessionId: SESSION_ID },
      });
      expect(yield* fileSystem.exists(outside)).toBe(true);

      yield* forkRemoveClaudeCopy({ configDir, copy });
      expect(yield* fileSystem.exists(copy.filePath)).toBe(false);
      expect(yield* fileSystem.exists(path.join(path.dirname(copy.filePath), copy.sessionId))).toBe(
        false,
      );
      expect(yield* fileSystem.exists(sourcePath)).toBe(true);
    }).pipe(Effect.scoped),
  );
});
