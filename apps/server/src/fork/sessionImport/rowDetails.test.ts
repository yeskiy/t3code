import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { ForkMergedFile } from "./fileKey.ts";
import { FORK_ROW_DETAIL_MAX_BYTES, forkReadRowDetails } from "./rowDetails.ts";
import {
  CODEX_THREAD_ID,
  SESSION_ID,
  claudeSession,
  codexRollout,
  codexRolloutName,
  growFixture,
  instanceId,
  jsonl,
  makeTempDir,
  piSession,
  writeFixture,
} from "./sessionImport.testkit.ts";

const MTIME_MS = 1_765_000_000_000;

const read = (provider: AgentSessionSource, filePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.stat(filePath);
    const entry = {
      provider,
      instanceId: instanceId(provider),
      homePath: "h",
      filePath,
      key: filePath,
      sizeBytes: Number(info.size),
      mtimeMs: MTIME_MS,
    };
    return yield* forkReadRowDetails({
      key: filePath,
      provider,
      primary: entry,
      instances: [entry],
    } satisfies ForkMergedFile);
  });

it.layer(NodeServices.layer)("forkReadRowDetails", (it) => {
  it.effect("uses the custom title of a Claude session", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const details = yield* read(
        "claudeAgent",
        writeFixture(
          path.join(tmp, `${SESSION_ID}.jsonl`),
          claudeSession({ cwd: "E:/x", customTitle: "Release work" }),
        ),
      );
      expect(details).toMatchObject({
        sessionId: SESSION_ID,
        title: "Release work",
        firstPrompt: "Fix the build",
        cwd: "E:/x",
        messageCount: 2,
        lastActiveAt: "2025-12-06T05:46:40.000Z",
        detail: { type: "read" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("counts all 450 messages of a long Claude session", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const details = yield* read(
        "claudeAgent",
        writeFixture(
          path.join(tmp, `${SESSION_ID}.jsonl`),
          claudeSession({ cwd: "E:/x", messages: 450 }),
        ),
      );
      expect(details.messageCount).toBe(450);
    }).pipe(Effect.scoped),
  );

  it.effect("reads the cwd and the thread id of a Codex rollout", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const details = yield* read(
        "codex",
        writeFixture(path.join(tmp, codexRolloutName()), codexRollout({ cwd: "E:/codex" })),
      );
      expect(details).toMatchObject({
        sessionId: CODEX_THREAD_ID,
        cwd: "E:/codex",
        firstPrompt: "Review this code",
        codexSubagent: false,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("marks a Codex subagent rollout", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const details = yield* read(
        "codex",
        writeFixture(
          path.join(tmp, codexRolloutName()),
          codexRollout({ cwd: "E:/codex", subagent: true }),
        ),
      );
      expect(details.codexSubagent).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("reads the header id and cwd of a Pi session", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const details = yield* read(
        "pi",
        writeFixture(path.join(tmp, "2026-08-24_pi.jsonl"), piSession({ cwd: "E:/pi" })),
      );
      expect(details).toMatchObject({ sessionId: "pi-session-1", cwd: "E:/pi", messageCount: 2 });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps an empty file as an unreadable row", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const details = yield* read(
        "claudeAgent",
        writeFixture(path.join(tmp, `${SESSION_ID}.jsonl`), ""),
      );
      expect(details).toMatchObject({
        sessionId: SESSION_ID,
        detail: { type: "unreadable", reason: "The file is empty." },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("reads the first 1 MB of a file above the detail limit", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const filePath = writeFixture(
        path.join(tmp, `${SESSION_ID}.jsonl`),
        claudeSession({ cwd: "E:/big", customTitle: "Big session" }),
      );
      growFixture(filePath, FORK_ROW_DETAIL_MAX_BYTES + 1);
      const details = yield* read("claudeAgent", filePath);
      expect(details).toMatchObject({
        title: "Big session",
        cwd: "E:/big",
        messageCount: null,
        detail: {
          type: "partial",
          reason: "Larger than 256 MB. Details come from the first 1 MB.",
        },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("gives no message count for a file with more than 100,000 records", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const details = yield* read(
        "claudeAgent",
        writeFixture(
          path.join(tmp, `${SESSION_ID}.jsonl`),
          claudeSession({ cwd: "E:/many", customTitle: "Many records" }) +
            jsonl(Array.from({ length: 100_001 }, () => ({ type: "progress" }))),
        ),
      );
      expect(details).toMatchObject({
        title: "Many records",
        cwd: "E:/many",
        messageCount: null,
        detail: { type: "partial", reason: "More than 100,000 records. Message count unknown." },
      });
    }).pipe(Effect.scoped),
  );
});
