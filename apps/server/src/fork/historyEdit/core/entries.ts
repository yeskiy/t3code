import type { HistoryEntry } from "../native/NativeHistoryAdapter.ts";

const PREVIEW_CHARS = 2_000;

export const preview = (text: string): string =>
  text.length > PREVIEW_CHARS ? text.slice(0, PREVIEW_CHARS) : text;

const formatCount = (n: number) => n.toLocaleString("en-US");

// Keeps the first head and last tail characters with one marker line between them.
export const trimText = (text: string, head: number, tail: number): string =>
  head + tail >= text.length
    ? text
    : `${text.slice(0, head)}\n[T3 trimmed ${formatCount(text.length - head - tail)} characters]\n${tail === 0 ? "" : text.slice(-tail)}`;

export const expandDeleteGroups = (
  entries: ReadonlyArray<HistoryEntry>,
  ids: ReadonlyArray<string>,
): ReadonlySet<string> => {
  const picked = new Set(ids);
  const groups = new Set(
    entries.filter((entry) => picked.has(entry.id)).map((entry) => entry.deleteGroup),
  );
  return new Set([
    ...ids,
    ...entries.filter((entry) => groups.has(entry.deleteGroup)).map((entry) => entry.id),
  ]);
};
