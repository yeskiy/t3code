import { trimText } from "../../../core/entries.ts";
import { activePath, blocks, buildUnits, byUuid, entries, type Unit } from "./model.ts";
import type { Block, Entry, Line, Transcript } from "./types.ts";

export type Op =
  | { kind: "editUserText"; uuid: string; block: number | null; text: string }
  | { kind: "editAssistantText"; uuid: string; block: number; text: string }
  | { kind: "editSystemContent"; uuid: string; content: string }
  | { kind: "deleteUnit"; unit: string }
  | { kind: "deleteUnits"; units: readonly string[] }
  | { kind: "removeToolCall"; toolUseId: string }
  | { kind: "trimToolResult"; toolUseId: string; head: number; tail: number };

export type ApplyResult =
  | { ok: true; transcript: Transcript }
  | { ok: false; index: number; error: string };

// oxlint-disable-next-line effecttsgo/extends-native-error -- Pure synchronous core error caught by tryApply outside Effect.
export class OpError extends Error {}

const fail = (message: string): never => {
  throw new OpError(message);
};

const need = (t: Transcript, uuid: string): Entry =>
  byUuid(t).get(uuid) ?? fail(`No entry has uuid ${uuid}.`);

const withContent = (e: Entry, content: string | Block[]): Entry => ({
  ...e,
  message: { ...e.message, content },
});

const replaceEntry = (t: Transcript, uuid: string, entry: Entry): Transcript => ({
  ...t,
  lines: t.lines.map((l) => (l.entry?.uuid === uuid ? { entry } : l)),
});

const textBlock = (e: Entry, block: number): Block =>
  blocks(e)[block]?.type === "text"
    ? (blocks(e)[block] as Block)
    : fail("The target is not a text block.");

const editText = (
  t: Transcript,
  uuid: string,
  type: "user" | "assistant",
  block: number | null,
  text: string,
) => {
  const e = need(t, uuid);
  if (e.type !== type) fail(`The entry is not a ${type} entry.`);
  if (buildUnits(t).some((u) => u.locked && u.main.includes(uuid))) fail("The unit is locked.");
  if (block === null) {
    return typeof e.message?.content === "string"
      ? replaceEntry(t, uuid, withContent(e, text))
      : fail("The content is not a text block.");
  }
  textBlock(e, block);
  return replaceEntry(
    t,
    uuid,
    withContent(
      e,
      blocks(e).map((b, i) => (i === block ? { ...b, text } : b)),
    ),
  );
};

const editSystem = (t: Transcript, uuid: string, content: string) => {
  const e = need(t, uuid);
  if (e.type !== "system") fail("The entry is not a system entry.");
  if (e.subtype === "compact_boundary") fail("A compact boundary is locked.");
  if (typeof e.content !== "string") fail("The system entry has no text content.");
  return replaceEntry(t, uuid, { ...e, content });
};

const pendingLastPrompt = (l: Line | undefined) =>
  l?.raw === undefined && l?.entry?.type === "last-prompt";

// Points resume at leaf. A run of ops shares one appended last-prompt line.
const setLeaf = (t: Transcript, leaf: string): Transcript => {
  const entry: Entry = {
    type: "last-prompt",
    lastPrompt: entries(t).findLast((e) => e.type === "last-prompt")?.lastPrompt ?? "",
    leafUuid: leaf,
    ...(t.sessionId !== null ? { sessionId: t.sessionId } : {}),
  };
  const kept = pendingLastPrompt(t.lines.at(-1)) ? t.lines.slice(0, -1) : t.lines;
  return { ...t, lines: [...kept, { entry }] };
};

// Chains order as the active path and drops removed entries.
// Off-path children of a removed entry move to its nearest kept ancestor.
const relink = (t: Transcript, order: string[], removed: ReadonlySet<string>): Transcript => {
  const map = byUuid(t);
  const rootParent = activePath(t)[0]?.parentUuid ?? null;
  const parentOf = new Map(
    order.map((u, i) => [u, i === 0 ? rootParent : (order[i - 1] as string)]),
  );
  const kept = (p: string | null | undefined, limit = map.size): string | null =>
    p == null || limit <= 0 ? null : removed.has(p) ? kept(map.get(p)?.parentUuid, limit - 1) : p;
  const lines = t.lines.flatMap((l): Line[] => {
    const e = l.entry;
    if (!e?.uuid) return [l];
    if (removed.has(e.uuid)) return [];
    const parent = parentOf.has(e.uuid) ? parentOf.get(e.uuid) : kept(e.parentUuid);
    return parent === (e.parentUuid ?? null)
      ? [l]
      : [{ entry: { ...e, parentUuid: parent ?? null } }];
  });
  const leaf = order.at(-1) ?? fail("The active path is empty.");
  return setLeaf({ ...t, lines }, leaf);
};

const pathOrder = (t: Transcript) => activePath(t).map((e) => e.uuid as string);

const removeEntries = (t: Transcript, removed: ReadonlySet<string>) =>
  relink(
    t,
    pathOrder(t).filter((u) => !removed.has(u)),
    removed,
  );

const findUnit = (units: Unit[], key: string): Unit => {
  const unit = units.find((u) => u.key === key) ?? fail(`No unit has key ${key}.`);
  return unit.locked ? fail("The unit is locked.") : unit;
};

// Deletes the units in one relink. A tool unit takes its side-branch results with it.
const deleteUnits = (t: Transcript, keys: readonly string[]) => {
  const units = buildUnits(t);
  if (keys.length === 0) fail("No unit is selected.");
  return removeEntries(
    t,
    new Set(keys.flatMap((key) => findUnit(units, key)).flatMap((u) => [...u.entries, ...u.side])),
  );
};

const isCallBlock = (toolUseId: string) => (b: Block) =>
  (b.type === "tool_use" && b.id === toolUseId) ||
  (b.type === "tool_result" && b.tool_use_id === toolUseId);

const lockedTool = (t: Transcript, toolUseId: string) =>
  buildUnits(t).some(
    (u) =>
      u.locked &&
      [...u.main, ...u.side].some((id) =>
        blocks(byUuid(t).get(id) ?? {}).some(isCallBlock(toolUseId)),
      ),
  );

// Removes one tool call and its result. A line with no other block goes, others lose the block.
const removeToolCall = (t: Transcript, toolUseId: string) => {
  const hits = entries(t).filter((e) => blocks(e).some(isCallBlock(toolUseId)));
  if (!hits.some((e) => blocks(e).some((b) => b.type === "tool_use"))) {
    fail(`No tool call has id ${toolUseId}.`);
  }
  if (lockedTool(t, toolUseId)) fail("The unit is locked.");
  const whole = new Set(
    hits.filter((e) => blocks(e).every(isCallBlock(toolUseId))).map((e) => e.uuid as string),
  );
  const trimmed = hits
    .filter((e) => !whole.has(e.uuid as string))
    .reduce(
      (acc, e) =>
        replaceEntry(
          acc,
          e.uuid as string,
          withContent(
            e,
            blocks(e).filter((b) => !isCallBlock(toolUseId)(b)),
          ),
        ),
      t,
    );
  return whole.size > 0 ? removeEntries(trimmed, whole) : trimmed;
};

const trimResultContent = (content: unknown, head: number, tail: number): unknown =>
  typeof content === "string"
    ? trimText(content, head, tail)
    : Array.isArray(content)
      ? content.map((c: Block) =>
          c.type === "text" && typeof c.text === "string"
            ? { ...c, text: trimText(c.text, head, tail) }
            : c,
        )
      : content;

// Trims every text part of the result of one tool call. Images and is_error stay.
const trimToolResult = (t: Transcript, toolUseId: string, head: number, tail: number) => {
  const hits = entries(t).filter((e) =>
    blocks(e).some((b) => b.type === "tool_result" && b.tool_use_id === toolUseId),
  );
  if (hits.length === 0) fail(`No tool result answers ${toolUseId}.`);
  if (lockedTool(t, toolUseId)) fail("The unit is locked.");
  return hits.reduce(
    (acc, e) =>
      replaceEntry(
        acc,
        e.uuid as string,
        withContent(
          e,
          blocks(e).map((b) =>
            b.type === "tool_result" && b.tool_use_id === toolUseId
              ? { ...b, content: trimResultContent(b.content, head, tail) }
              : b,
          ),
        ),
      ),
    t,
  );
};

export const applyOp = (t: Transcript, op: Op): Transcript => {
  switch (op.kind) {
    case "editUserText":
      return editText(t, op.uuid, "user", op.block, op.text);
    case "editAssistantText":
      return editText(t, op.uuid, "assistant", op.block, op.text);
    case "editSystemContent":
      return editSystem(t, op.uuid, op.content);
    case "deleteUnit":
      return deleteUnits(t, [op.unit]);
    case "deleteUnits":
      return deleteUnits(t, op.units);
    case "removeToolCall":
      return removeToolCall(t, op.toolUseId);
    case "trimToolResult":
      return trimToolResult(t, op.toolUseId, op.head, op.tail);
  }
};

export const applyOps = (t: Transcript, ops: readonly Op[]): Transcript => ops.reduce(applyOp, t);

export const tryApply = (base: Transcript, items: readonly Op[]): ApplyResult =>
  items.reduce<ApplyResult>(
    (acc, op, index) => {
      if (!acc.ok) return acc;
      try {
        return { ok: true, transcript: applyOp(acc.transcript, op) };
      } catch (error) {
        return {
          ok: false,
          index,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    { ok: true, transcript: base },
  );
