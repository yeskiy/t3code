import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { type ForkDiscoveryItem, forkDiscoverSessionFiles } from "./discover.ts";
import type { ForkInstanceSessionRoot } from "./instanceHomes.ts";
import { instanceId, linkFolder, makeTempDir, writeFixture } from "./sessionImport.testkit.ts";

const SESSION_ID = "0b0f4c1e-1c1a-4d1e-9a5b-0e5b5d0f7a11";
const OLD_MTIME_MS = 1_700_000_000_000;

const claudeRoot = (id: string, homePath: string, path: Path.Path): ForkInstanceSessionRoot => ({
  provider: "claudeAgent",
  instanceId: instanceId(id),
  displayName: id,
  sessionsDir: path.join(homePath, "projects"),
  homePath,
});

const discover = (roots: ReadonlyArray<ForkInstanceSessionRoot>) =>
  forkDiscoverSessionFiles(roots).pipe(
    Stream.runCollect,
    Effect.map((items) => Array.from(items)),
  );

const files = (items: ReadonlyArray<ForkDiscoveryItem>) =>
  items.flatMap((item) => (item.type === "file" ? [item] : []));

const uuid = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

it.layer(NodeServices.layer)("forkDiscoverSessionFiles", (it) => {
  describe("Claude", () => {
    it.effect("lists a session that is years old", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = yield* makeTempDir();
        writeFixture(
          path.join(home, "projects", "E--x", `${SESSION_ID}.jsonl`),
          "{}\n",
          OLD_MTIME_MS,
        );
        const found = files(yield* discover([claudeRoot("claudeAgent", home, path)]));
        expect(found.map((item) => item.filePath)).toEqual([
          path.join(home, "projects", "E--x", `${SESSION_ID}.jsonl`),
        ]);
        expect(found[0]!.mtimeMs).toBe(OLD_MTIME_MS);
      }).pipe(Effect.scoped),
    );

    it.effect("lists 6,000 sessions in one folder", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = yield* makeTempDir();
        Array.from({ length: 6000 }, (_, index) =>
          writeFixture(path.join(home, "projects", "E--x", `${uuid(index)}.jsonl`), "{}\n"),
        );
        expect(files(yield* discover([claudeRoot("claudeAgent", home, path)]))).toHaveLength(6000);
      }).pipe(Effect.scoped),
    );

    it.effect("gives one key to a file that two roots reach through a link", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        const shared = path.join(tmp, "shared-projects");
        writeFixture(path.join(shared, "E--x", `${SESSION_ID}.jsonl`), "{}\n");
        linkFolder(shared, path.join(tmp, "claude", "projects"));
        linkFolder(shared, path.join(tmp, "claude-pag", "projects"));
        const found = files(
          yield* discover([
            claudeRoot("claudeAgent", path.join(tmp, "claude"), path),
            claudeRoot("claudeWork", path.join(tmp, "claude-pag"), path),
          ]),
        );
        expect(found).toHaveLength(2);
        expect(found[0]!.key).toBe(found[1]!.key);
        expect(new Set(found.map((item) => item.instanceId))).toEqual(
          new Set(["claudeAgent", "claudeWork"]),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("does not follow a link that points out of the root", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        writeFixture(path.join(tmp, "outside", `${SESSION_ID}.jsonl`), "{}\n");
        linkFolder(path.join(tmp, "outside"), path.join(tmp, "claude", "projects", "E--evil"));
        const items = yield* discover([claudeRoot("claudeAgent", path.join(tmp, "claude"), path)]);
        expect(files(items)).toEqual([]);
        expect(items).toEqual([
          expect.objectContaining({
            type: "cut",
            reason: "A link points outside the session folder.",
          }),
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("gives no entries and no failure for a missing root", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        expect(
          yield* discover([claudeRoot("claudeAgent", path.join(tmp, "missing"), path)]),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    );

    it.effect("skips files that are not session files", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = yield* makeTempDir();
        writeFixture(path.join(home, "projects", "E--x", "notes.jsonl"), "{}\n");
        writeFixture(
          path.join(home, "projects", "E--x", SESSION_ID, "subagents", `${SESSION_ID}.jsonl`),
          "{}\n",
        );
        expect(files(yield* discover([claudeRoot("claudeAgent", home, path)]))).toEqual([]);
      }).pipe(Effect.scoped),
    );
  });

  it.effect("lists Codex rollouts, compressed and archived ones too", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const home = yield* makeTempDir();
      const day = path.join(home, "sessions", "2025", "01", "02");
      writeFixture(path.join(day, `rollout-2025-01-02T00-00-00-${SESSION_ID}.jsonl`), "{}\n");
      writeFixture(path.join(day, `rollout-2025-01-02T00-00-01-${uuid(1)}.jsonl.zst`), "x");
      writeFixture(
        path.join(home, "archived_sessions", `rollout-2024-01-02T00-00-00-${uuid(2)}.jsonl`),
        "{}\n",
      );
      const found = files(
        yield* discover([
          {
            provider: "codex",
            instanceId: instanceId("codex"),
            displayName: "codex",
            sessionsDir: path.join(home, "sessions"),
            homePath: home,
          },
        ]),
      );
      expect(found.map((item) => path.basename(item.filePath)).toSorted()).toEqual([
        `rollout-2024-01-02T00-00-00-${uuid(2)}.jsonl`,
        `rollout-2025-01-02T00-00-00-${SESSION_ID}.jsonl`,
        `rollout-2025-01-02T00-00-01-${uuid(1)}.jsonl.zst`,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("lists Pi sessions in cwd folders and flat in the sessions folder", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const sessions = yield* makeTempDir();
      writeFixture(path.join(sessions, "--E--x--", "2025-01-01_a.jsonl"), "{}\n");
      writeFixture(path.join(sessions, "2025-01-01_b.jsonl"), "{}\n");
      const found = files(
        yield* discover([
          {
            provider: "pi",
            instanceId: instanceId("pi"),
            displayName: "pi",
            sessionsDir: sessions,
            homePath: sessions,
          },
        ]),
      );
      expect(found.map((item) => path.basename(item.filePath)).toSorted()).toEqual([
        "2025-01-01_a.jsonl",
        "2025-01-01_b.jsonl",
      ]);
    }).pipe(Effect.scoped),
  );
});
