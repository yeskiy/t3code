import { describe, expect, it } from "@effect/vitest";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { forkFileKey, forkMergeEntries } from "./fileKey.ts";
import { instanceId } from "./sessionImport.testkit.ts";

const entry = (id: string, filePath: string, key: string) => ({
  provider: "claudeAgent" as const,
  instanceId: instanceId(id),
  homePath: "h",
  filePath,
  key,
  sizeBytes: 10,
  mtimeMs: 1,
});

const info = (ino: Option.Option<bigint>) => ({ dev: 7n, ino }) as FileSystem.File.Info;

describe("forkMergeEntries", () => {
  it("makes one row for one physical file seen by two instances", () => {
    const merged = forkMergeEntries([
      entry("claudeWork", "C:/u/.claude-pag/projects/E--x/a.jsonl", "7:99"),
      entry("claudeAgent", "C:/u/.claude/projects/E--x/a.jsonl", "7:99"),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.instances.map((it) => it.instanceId)).toEqual(["claudeAgent", "claudeWork"]);
    expect(merged[0]!.primary.instanceId).toBe("claudeAgent");
  });

  it("keeps two files with the same name in different folders apart", () => {
    expect(
      forkMergeEntries([
        entry("claudeAgent", "C:/u/.claude/projects/E--x/a.jsonl", "7:1"),
        entry("claudeAgent", "C:/u/.claude/projects/E--y/a.jsonl", "7:2"),
      ]),
    ).toHaveLength(2);
  });

  it("orders other instances by id after the default instance", () => {
    const merged = forkMergeEntries([
      entry("zeta", "a", "7:1"),
      entry("alpha", "b", "7:1"),
      entry("claudeAgent", "c", "7:1"),
    ]);
    expect(merged[0]!.instances.map((it) => it.instanceId)).toEqual([
      "claudeAgent",
      "alpha",
      "zeta",
    ]);
  });
});

describe("forkFileKey", () => {
  it("uses the device and the inode when the inode is above 0", () => {
    expect(forkFileKey(info(Option.some(99n)), "C:/X/a.jsonl", "win32")).toBe("7:99");
  });

  it("uses the lower-case real path on Windows when there is no inode", () => {
    expect(forkFileKey(info(Option.some(0n)), "C:/X/a.jsonl", "win32")).toBe("path:c:/x/a.jsonl");
    expect(forkFileKey(info(Option.none()), "/X/a.jsonl", "linux")).toBe("path:/X/a.jsonl");
  });
});
