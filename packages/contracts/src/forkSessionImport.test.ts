import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  ForkSessionCatalogEvent,
  ForkSessionImportItem,
  ForkSessionResolveResult,
  ForkSessionRunInput,
} from "./forkSessionImport.ts";

const decodeEvent = Schema.decodeUnknownSync(ForkSessionCatalogEvent);
const encodeEvent = Schema.encodeSync(ForkSessionCatalogEvent);
const decodeItem = Schema.decodeSync(ForkSessionImportItem);
const decodeResolveResult = Schema.decodeSync(ForkSessionResolveResult);
const decodeRunInput = Schema.decodeSync(ForkSessionRunInput);

describe("forkSessionImport contracts", () => {
  it("round-trips a rows event", () => {
    const event = {
      type: "rows",
      rows: [
        {
          key: "12:3456",
          provider: "claudeAgent",
          sessionId: "0b0f4c1e-1c1a-4d1e-9a5b-0e5b5d0f7a11",
          filePath: "C:/Users/u/.claude/projects/E--x/0b0f4c1e-1c1a-4d1e-9a5b-0e5b5d0f7a11.jsonl",
          title: "Fix the build",
          firstPrompt: "Fix the build",
          cwd: "E:/x",
          lastActiveAt: "2026-12-01T10:00:00.000Z",
          sizeBytes: 2048,
          messageCount: 12,
          detail: { type: "read" },
          instances: [
            { instanceId: "claudeAgent", filePath: "C:/Users/u/.claude/projects/E--x/a.jsonl" },
          ],
          imported: [],
          suggestedProjectId: null,
        },
      ],
    };
    expect(encodeEvent(decodeEvent(event))).toEqual(event);
  });

  it("round-trips a done event with cuts", () => {
    const event = {
      type: "done",
      totalRows: 3,
      cuts: [
        {
          provider: "codex",
          instanceId: "codex",
          reason: "The file could not be read: permission denied",
          count: 2,
        },
      ],
      scannedAt: "2026-12-01T10:00:00.000Z",
    };
    expect(encodeEvent(decodeEvent(event))).toEqual(event);
  });

  it("accepts an item without a target project", () => {
    expect(() =>
      decodeItem({
        key: "12:3456",
        instanceId: "claudeAgent",
        projectId: null,
      }),
    ).not.toThrow();
  });

  it("keeps a refused verdict message", () => {
    const result = decodeResolveResult({
      items: [
        {
          key: "12:3456",
          instanceId: "claudeAgent",
          projectId: "p1",
          targetRoot: "E:/Projects/Opened/@pag/app",
          mode: "copy",
          guard: { type: "refused", message: "Personal may not work in E:/Projects/Opened/@pag" },
          problems: [],
          blocked: false,
        },
      ],
    });
    expect(result.items[0]!.guard).toMatchObject({ type: "refused" });
  });

  it("maps project ids to the roots the client saw", () => {
    const input = decodeRunInput({
      items: [{ key: "12:3456", instanceId: "codex", projectId: "p1" }],
      expectedRoots: { p1: "E:/x" },
    });
    expect(input.expectedRoots).toEqual({ p1: "E:/x" });
  });
});
