import type { ForkHistoryEntry, OrchestrationV2TurnItem, ThreadId } from "@t3tools/contracts";

import { preview } from "../../core/entries.ts";
import { activePath, blocks, buildUnits, byUuid, type Unit, walkToRoot } from "./core/model.ts";
import type { Block, Entry, Transcript } from "./core/types.ts";
import { mapUnitsToItems } from "./itemMap.ts";

// Where an entry lives in the transcript, so an op can reach the lines behind it.
export type EntryRef =
  | { readonly type: "unit"; readonly unitKey: string }
  | { readonly type: "tool"; readonly toolUseId: string }
  | { readonly type: "fixed" };

export interface TextRef {
  readonly uuid: string;
  readonly block: number | null;
}

export interface ClaudeEntry {
  readonly entry: ForkHistoryEntry;
  readonly ref: EntryRef;
  readonly textRefs: ReadonlyArray<TextRef>;
  readonly full: { readonly text: string; readonly input: string; readonly output: string };
}

const THINKING = new Set(["thinking", "redacted_thinking"]);

const isThinkingOnly = (e: Entry) =>
  blocks(e).length > 0 && blocks(e).every((b) => THINKING.has(b.type));

const resultText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((c: Block) =>
            c.type === "text" && typeof c.text === "string" ? c.text : `[${c.type}]`,
          )
          .join("\n")
      : "";

const textRefsOf = (e: Entry): ReadonlyArray<TextRef> =>
  typeof e.message?.content === "string"
    ? [{ uuid: e.uuid as string, block: null }]
    : blocks(e).flatMap((b, index) =>
        b.type === "text" ? [{ uuid: e.uuid as string, block: index }] : [],
      );

const refText = (map: ReadonlyMap<string, Entry>, ref: TextRef): string => {
  const e = map.get(ref.uuid);
  if (e === undefined) return "";
  return ref.block === null
    ? typeof e.message?.content === "string"
      ? e.message.content
      : ""
    : String(blocks(e)[ref.block]?.text ?? "");
};

const thinkingText = (e: Entry) =>
  blocks(e)
    .map((b) => (b.type === "thinking" ? String(b.thinking ?? "") : "[redacted thinking]"))
    .join("\n");

const lineText = (e: Entry): string =>
  e.type === "system"
    ? typeof e.content === "string"
      ? e.content
      : ""
    : typeof e.message?.content === "string"
      ? e.message.content
      : blocks(e)
          .flatMap((b) => (b.type === "text" ? [String(b.text ?? "")] : []))
          .join("\n");

const messageId = (e: Entry | undefined) =>
  typeof e?.message?.id === "string" ? e.message.id : null;

interface Draft {
  readonly id: string;
  readonly kind: ForkHistoryEntry["kind"];
  readonly time: string | null;
  readonly text: string | null;
  readonly textRefs: ReadonlyArray<TextRef>;
  readonly tool: ForkHistoryEntry["tool"];
  readonly full: ClaudeEntry["full"];
  readonly group: string;
  readonly canDelete: boolean;
  readonly canEdit: boolean;
  readonly canTrim: boolean;
  readonly lock: ForkHistoryEntry["lock"];
  readonly itemIds: ReadonlyArray<string>;
  readonly ref: EntryRef;
}

const NO_FULL = { text: "", input: "", output: "" };

const finish = (draft: Draft, turn: number, map: ReadonlyMap<string, Entry>): ClaudeEntry => {
  const chars = draft.textRefs.map((ref) => refText(map, ref).length);
  return {
    entry: {
      id: draft.id,
      kind: draft.kind,
      turn,
      time: draft.time,
      text: draft.text === null ? null : preview(draft.text),
      textChars: draft.text?.length ?? 0,
      textBlocks: chars.map((n, index) => ({ index, chars: n })),
      tool: draft.tool,
      deleteGroup: draft.group,
      can: {
        delete: draft.lock === null && draft.canDelete,
        editText: draft.lock === null && draft.canEdit,
        trim: draft.lock === null && draft.canTrim,
      },
      lock: draft.lock,
      t3ItemIds: draft.itemIds,
    },
    ref: draft.ref,
    textRefs: draft.textRefs,
    full: draft.full,
  };
};

const unitLock = (u: Unit, e: Entry | undefined): ForkHistoryEntry["lock"] =>
  u.handoff
    ? "handoff"
    : u.compactSummary || (e?.type === "system" && e.subtype === "compact_boundary")
      ? "compactionMarker"
      : u.meta
        ? "providerMeta"
        : u.locked
          ? "providerMeta"
          : null;

// Entries before the last compaction: the model no longer reads them, so they stay read-only.
const beforeCompaction = (t: Transcript, map: ReadonlyMap<string, Entry>): ReadonlyArray<Draft> => {
  const root = activePath(t)[0];
  const parent = typeof root?.logicalParentUuid === "string" ? root.logicalParentUuid : null;
  if (root?.type !== "system" || root.subtype !== "compact_boundary" || parent === null) return [];
  return walkToRoot(new Map(map), parent).path.flatMap((e): Draft[] => {
    if (e.type !== "user" && e.type !== "assistant" && e.type !== "system") return [];
    const tool = blocks(e).some((b) => b.type === "tool_use" || b.type === "tool_result");
    const text = isThinkingOnly(e) ? thinkingText(e) : lineText(e);
    return [
      {
        id: e.uuid as string,
        kind: tool
          ? "tool"
          : isThinkingOnly(e)
            ? "reasoning"
            : (e.type as "user" | "assistant" | "system"),
        time: typeof e.timestamp === "string" ? e.timestamp : null,
        text,
        textRefs: [],
        tool: null,
        full: { ...NO_FULL, text },
        group: e.uuid as string,
        canDelete: false,
        canEdit: false,
        canTrim: false,
        lock: "beforeCompaction",
        itemIds: [],
        ref: { type: "fixed" },
      },
    ];
  });
};

// Builds the editor entries of the active path. T3 links come from the item map.
export const claudeEntries = (input: {
  readonly transcript: Transcript;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly threadId: ThreadId;
}): ReadonlyArray<ClaudeEntry> => {
  const t = input.transcript;
  const map = byUuid(t);
  const units = buildUnits(t);
  const links = mapUnitsToItems({ transcript: t, items: input.items, threadId: input.threadId });
  const itemsById = new Map(input.items.map((item) => [item.id as string, item] as const));
  const unitItems = (u: Unit) =>
    (links.get(u.key)?.itemIds ?? []).flatMap((id) => {
      const item = itemsById.get(id);
      return item === undefined ? [] : [item];
    });
  const thinkingMessages = new Set(
    activePath(t).flatMap((e) =>
      blocks(e).some((b) => THINKING.has(b.type)) && messageId(e) !== null
        ? [messageId(e) as string]
        : [],
    ),
  );
  const groupOf = (e: Entry | undefined, own: string) => {
    const id = messageId(e);
    return id !== null && thinkingMessages.has(id) ? `msg:${id}` : own;
  };
  const timeOf = (e: Entry | undefined) => (typeof e?.timestamp === "string" ? e.timestamp : null);

  const unitDrafts = (u: Unit): ReadonlyArray<Draft> => {
    const lines = u.main.flatMap((id) => (map.has(id) ? [map.get(id) as Entry] : []));
    const first = lines[0];
    const lock = unitLock(u, first);
    const items = unitItems(u);
    const base = {
      lock,
      ref: { type: "unit" as const, unitKey: u.key },
      canTrim: false,
      tool: null,
    };
    if (u.kind === "user" || u.kind === "system") {
      const textRefs = u.kind === "user" ? lines.flatMap(textRefsOf) : [];
      const text = lines.map(lineText).join("\n");
      return [
        {
          ...base,
          id: u.key,
          kind:
            u.compactSummary || (first?.type === "system" && first.subtype === "compact_boundary")
              ? "compaction"
              : u.kind,
          time: timeOf(first),
          text,
          textRefs,
          full: { ...NO_FULL, text },
          group: u.key,
          canDelete: true,
          canEdit: textRefs.length > 0,
          itemIds: items.map((item) => item.id),
        },
      ];
    }
    if (u.kind === "assistant") {
      const thinking = lines.filter(isThinkingOnly);
      const texts = lines.filter((e) => !isThinkingOnly(e));
      const group = groupOf(first, u.key);
      const reasoningText = thinking.map(thinkingText).join("\n");
      const replyRefs = texts.flatMap(textRefsOf);
      const reply = replyRefs.map((ref) => refText(map, ref)).join("\n");
      return [
        ...(thinking.length === 0
          ? []
          : [
              {
                ...base,
                id: thinking[0]?.uuid as string,
                kind: "reasoning" as const,
                time: timeOf(thinking[0]),
                text: reasoningText,
                textRefs: [],
                full: { ...NO_FULL, text: reasoningText },
                group,
                canDelete: false,
                canEdit: false,
                itemIds: items.filter((item) => item.type === "reasoning").map((item) => item.id),
              },
            ]),
        ...(texts.length === 0
          ? []
          : [
              {
                ...base,
                id: u.key,
                kind: "assistant" as const,
                time: timeOf(texts[0]),
                text: reply,
                textRefs: replyRefs,
                full: { ...NO_FULL, text: reply },
                group,
                canDelete: true,
                canEdit: replyRefs.length > 0,
                itemIds: items.filter((item) => item.type !== "reasoning").map((item) => item.id),
              },
            ]),
      ];
    }
    if (u.kind !== "tool") return [];
    const all = [...u.main, ...u.side].flatMap((id) => (map.has(id) ? [map.get(id) as Entry] : []));
    return lines.flatMap((e) =>
      blocks(e).flatMap((b): Draft[] => {
        if (b.type !== "tool_use" || typeof b.id !== "string") return [];
        const toolUseId = b.id;
        const result = all
          .flatMap((r) => blocks(r))
          .find((r) => r.type === "tool_result" && r.tool_use_id === toolUseId);
        const input = JSON.stringify(b.input ?? {}, null, 2);
        const output = result === undefined ? null : resultText(result.content);
        return [
          {
            lock,
            ref: { type: "tool", toolUseId },
            id: toolUseId,
            kind: "tool",
            time: timeOf(e),
            text: null,
            textRefs: [],
            tool: {
              name: String(b.name ?? ""),
              input: preview(input),
              output: output === null ? null : preview(output),
              outputChars: output?.length ?? 0,
              isError: result?.is_error === true,
            },
            full: { text: "", input, output: output ?? "" },
            group: groupOf(e, toolUseId),
            canDelete: true,
            canEdit: false,
            canTrim: output !== null,
            itemIds: items
              .filter(
                (item) =>
                  item.nativeItemRef?.nativeId === toolUseId ||
                  (item.nativeItemRef?.nativeId ?? "").startsWith(`${toolUseId}:`),
              )
              .map((item) => item.id),
          },
        ];
      }),
    );
  };

  const drafts = [...beforeCompaction(t, map), ...units.flatMap(unitDrafts)];
  const startsTurn = drafts.map(
    (draft, index) => index > 0 && draft.kind === "user" && draft.lock === null,
  );
  return drafts.map((draft, index) =>
    finish(draft, startsTurn.slice(0, index + 1).filter(Boolean).length, map),
  );
};
