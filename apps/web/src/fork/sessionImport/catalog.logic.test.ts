import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ForkSessionRow } from "@t3tools/contracts/forkSessionImport";
import { describe, expect, it } from "vite-plus/test";

import {
  commonInstances,
  defaultFilters,
  defaultTarget,
  emptyCatalogState,
  filterRows,
  folderOptions,
  importItems,
  reduceCatalogEvent,
  selectAllMatching,
  setTargetForSelection,
  sortRows,
} from "./catalog.logic";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const row = (key: string, patch: Partial<ForkSessionRow> = {}): ForkSessionRow =>
  ({
    key,
    provider: "claudeAgent",
    sessionId: `session-${key}`,
    filePath: `C:/u/.claude/projects/x/${key}.jsonl`,
    title: `Title ${key}`,
    firstPrompt: `Prompt ${key}`,
    cwd: "E:\\Projects\\Opened\\app",
    lastActiveAt: "2026-12-01T12:00:00.000Z",
    sizeBytes: 100,
    messageCount: 10,
    detail: { type: "read" },
    instances: [{ instanceId: "claudeAgent", filePath: "a" }],
    imported: [],
    suggestedProjectId: null,
    ...patch,
  }) as ForkSessionRow;

const rowsOf = (...rows: ReadonlyArray<ForkSessionRow>) =>
  new Map(rows.map((entry) => [entry.key, entry]));

describe("filterRows", () => {
  it("matches the first prompt case-insensitively", () => {
    const rows = [row("a", { firstPrompt: "Fix the Build" }), row("b")];
    expect(
      filterRows(rows, { ...defaultFilters, text: "fix the build" }).map((r) => r.key),
    ).toEqual(["a"]);
  });

  it("matches a sub path with mixed separators in the folder filter", () => {
    const rows = [
      row("a", { cwd: "E:\\Projects\\Opened\\app\\pkg" }),
      row("b", { cwd: "E:/Projects/Other" }),
      row("c", { cwd: null }),
    ];
    expect(
      filterRows(rows, { ...defaultFilters, folder: "opened/APP\\pkg" }).map((r) => r.key),
    ).toEqual(["a"]);
  });

  it("keeps an inclusive date range", () => {
    const rows = [
      row("a", { lastActiveAt: "2026-11-30T12:00:00.000Z" }),
      row("b", { lastActiveAt: "2026-12-01T12:00:00.000Z" }),
      row("c", { lastActiveAt: "2026-12-03T12:00:00.000Z" }),
      row("d", { lastActiveAt: null }),
    ];
    expect(
      filterRows(rows, { ...defaultFilters, from: "2026-12-01", to: "2026-12-03" }).map(
        (r) => r.key,
      ),
    ).toEqual(["b", "c"]);
  });

  it("hides rows with a live import in the new view", () => {
    const thread = { threadId: "t", instanceId: "claudeAgent", projectId: projectA };
    const rows = [
      row("a", { imported: [{ ...thread, deleted: false }] as never }),
      row("b", { imported: [{ ...thread, deleted: true }] as never }),
      row("c"),
    ];
    expect(filterRows(rows, { ...defaultFilters, imported: "new" }).map((r) => r.key)).toEqual([
      "b",
      "c",
    ]);
    expect(filterRows(rows, { ...defaultFilters, imported: "imported" }).map((r) => r.key)).toEqual(
      ["a"],
    );
  });

  it("filters by provider and instance", () => {
    const rows = [
      row("a"),
      row("b", { provider: "codex", instances: [{ instanceId: "codex", filePath: "b" }] as never }),
    ];
    expect(filterRows(rows, { ...defaultFilters, providers: ["codex"] }).map((r) => r.key)).toEqual(
      ["b"],
    );
    expect(
      filterRows(rows, { ...defaultFilters, instances: ["claudeAgent"] }).map((r) => r.key),
    ).toEqual(["a"]);
  });
});

describe("sortRows", () => {
  it("puts the newest first and rows without a date last", () => {
    const rows = [
      row("a", { lastActiveAt: null }),
      row("b", { lastActiveAt: "2026-12-01T12:00:00.000Z" }),
      row("c", { lastActiveAt: "2026-12-02T12:00:00.000Z" }),
    ];
    expect(sortRows(rows, "lastActive").map((r) => r.key)).toEqual(["c", "b", "a"]);
    expect(
      sortRows([row("x", { title: "b" }), row("y", { title: "a" })], "title").map((r) => r.key),
    ).toEqual(["y", "x"]);
  });
});

describe("selection", () => {
  it("adds only visible rows and keeps hidden selected rows", () => {
    expect([...selectAllMatching(new Set(["hidden"]), [row("a"), row("b")])]).toEqual([
      "hidden",
      "a",
      "b",
    ]);
  });

  it("skips rows that cannot use the instance", () => {
    const rows = rowsOf(
      row("a", {
        instances: [
          { instanceId: "claudeAgent", filePath: "a" },
          { instanceId: "claudeWork", filePath: "a2" },
        ] as never,
      }),
      row("b"),
    );
    const targets = setTargetForSelection(new Map(), new Set(["a", "b"]), rows, {
      instanceId: "claudeWork",
    });
    expect(targets.get("a")).toEqual({ projectId: null, instanceId: "claudeWork" });
    expect(targets.has("b")).toBe(false);
  });

  it("sets a project on each selected row", () => {
    const targets = setTargetForSelection(
      new Map(),
      new Set(["a", "b"]),
      rowsOf(row("a"), row("b"), row("c")),
      { projectId: projectB },
    );
    expect([...targets.keys()]).toEqual(["a", "b"]);
    expect(targets.get("b")).toEqual({ projectId: projectB, instanceId: "claudeAgent" });
  });

  it("lists only the instances that every selected row can use", () => {
    const rows = rowsOf(
      row("a", {
        instances: [
          { instanceId: "claudeAgent", filePath: "a" },
          { instanceId: "claudeWork", filePath: "a2" },
        ] as never,
      }),
      row("b"),
    );
    expect(commonInstances(new Set(["a", "b"]), rows)).toEqual(["claudeAgent"]);
    expect(commonInstances(new Set(["a"]), rows)).toEqual(["claudeAgent", "claudeWork"]);
  });
});

describe("importItems", () => {
  it("uses the default target for a row without an entry", () => {
    const rows = rowsOf(row("a", { suggestedProjectId: projectA }), row("b"));
    const targets = new Map([["b", { projectId: projectB, instanceId: "claudeAgent" }]]);
    expect(importItems(new Set(["a", "b"]), rows, targets)).toEqual([
      { key: "a", instanceId: "claudeAgent", projectId: projectA },
      { key: "b", instanceId: "claudeAgent", projectId: projectB },
    ]);
  });

  it("uses a preset project before the suggestion", () => {
    expect(defaultTarget(row("a", { suggestedProjectId: projectA }), projectB)).toEqual({
      projectId: projectB,
      instanceId: "claudeAgent",
    });
  });
});

describe("reduceCatalogEvent", () => {
  it("replaces a row with the same key and keeps progress and cuts", () => {
    const first = reduceCatalogEvent(emptyCatalogState, { type: "rows", rows: [row("a")] });
    const second = reduceCatalogEvent(first, {
      type: "rows",
      rows: [row("a", { title: "New" }), row("b")],
    });
    expect([...second.rows.values()].map((r) => r.title)).toEqual(["New", "Title b"]);
    const progressed = reduceCatalogEvent(second, {
      type: "progress",
      filesFound: 4,
      filesRead: 2,
    });
    expect(progressed.progress).toEqual({ filesFound: 4, filesRead: 2 });
    const done = reduceCatalogEvent(progressed, {
      type: "done",
      totalRows: 2,
      cuts: [],
      scannedAt: "2026-12-15T10:00:00.000Z",
    } as never);
    expect(done.done).toEqual({ totalRows: 2, cuts: [] });
  });
});

describe("folderOptions", () => {
  it("counts rows per folder and sorts by count", () => {
    expect(
      folderOptions([
        row("a", { cwd: "E:/b" }),
        row("b", { cwd: "E:/a" }),
        row("c", { cwd: "E:/a" }),
      ]),
    ).toEqual([
      { folder: "E:/a", count: 2 },
      { folder: "E:/b", count: 1 },
    ]);
  });
});
