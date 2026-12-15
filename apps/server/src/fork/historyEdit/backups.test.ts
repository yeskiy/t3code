import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import { BACKUPS_KEPT, listBackups, readBackup, safeSegment, writeBackup } from "./backups.ts";

const driver = ProviderDriverKind.make("claudeAgent");

describe("history edit backups", () => {
  it.effect("keeps the 20 newest backups with safe names", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-history-backups-" });
      const scope = { stateDir, driver, nativeId: "C:\\Users\\me\\..\\session.jsonl" };
      yield* Effect.forEach(
        Array.from({ length: 22 }, (_, n) => n),
        (n) =>
          writeBackup({ ...scope, ext: "jsonl", contents: `backup ${n}\n` }).pipe(
            Effect.andThen(TestClock.adjust("1 second")),
          ),
        { discard: true },
      );
      const listed = yield* listBackups(scope);
      assert.strictEqual(listed.length, BACKUPS_KEPT);
      assert.isTrue(listed.every((ref) => !/[\\/]|\.\./.test(ref.id)));
      assert.strictEqual(yield* readBackup(scope, listed[0]!.id), "backup 21\n");
      assert.notInclude(safeSegment(scope.nativeId), "..");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses a backup id that is not in the list", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-history-backups-" });
      const scope = { stateDir, driver, nativeId: "session" };
      yield* writeBackup({ ...scope, ext: "jsonl", contents: "x" });
      const missing = yield* Effect.flip(readBackup(scope, "20000101T000000Z.jsonl"));
      assert.strictEqual(missing.code, "badBackup");
      const escape = yield* Effect.flip(readBackup(scope, "../../secret.jsonl"));
      assert.strictEqual(escape.code, "badBackup");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
