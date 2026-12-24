import * as NodeZlib from "node:zlib";

import type { ForkSessionRowDetail } from "@t3tools/contracts/forkSessionImport";
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { parseAgentSessionTranscript } from "../../project/AgentSessionScanner.ts";
import type { ForkMergedFile } from "./fileKey.ts";

export const FORK_ROW_DETAIL_MAX_BYTES = 256 * 1024 * 1024;
const PREFIX_BYTES = 1024 * 1024;
const MAX_RECORDS = 100_000;
const CWD_SEARCH_LINES = 1_000;
const FIRST_PROMPT_CHARS = 300;
const CODEX_ROLLOUT_ID_PATTERN =
  /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$/i;

export interface ForkRowDetails {
  readonly sessionId: string;
  readonly title: string;
  readonly firstPrompt: string;
  readonly cwd: string | null;
  readonly messageCount: number | null;
  readonly lastActiveAt: string | null;
  readonly detail: ForkSessionRowDetail;
  /** A Codex subagent rollout. It belongs to its parent session and gets no row. */
  readonly codexSubagent: boolean;
}

interface FileText {
  readonly text: string;
  readonly complete: boolean;
}

interface CwdFact {
  readonly cwd: string | null;
  readonly codexSubagent: boolean;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const nonBlank = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value : null;

const parseLine = (line: string): Record<string, unknown> | null => {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
};

const cwdOfRecord = (provider: ForkMergedFile["provider"], line: string): CwdFact | null => {
  if (!line.includes('"cwd"')) return null;
  const record = parseLine(line);
  if (record === null) return null;
  if (provider === "pi") {
    return record.type === "session" ? { cwd: nonBlank(record.cwd), codexSubagent: false } : null;
  }
  if (provider === "claudeAgent") {
    return nonBlank(record.cwd) === null
      ? null
      : { cwd: nonBlank(record.cwd), codexSubagent: false };
  }
  const payload = asRecord(record.payload);
  if (record.type !== "session_meta" || payload === null) return null;
  const source = asRecord(payload.source);
  return {
    cwd: nonBlank(payload.cwd),
    codexSubagent:
      source !== null && (Object.hasOwn(source, "subagent") || Object.hasOwn(source, "subAgent")),
  };
};

const firstCwd = (
  provider: ForkMergedFile["provider"],
  lines: ReadonlyArray<string>,
  index = 0,
): CwdFact =>
  index >= Math.min(lines.length, CWD_SEARCH_LINES)
    ? { cwd: null, codexSubagent: false }
    : (cwdOfRecord(provider, lines[index]!) ?? firstCwd(provider, lines, index + 1));

const decodeChunks = (chunks: ReadonlyArray<Uint8Array>): string => {
  const decoder = new TextDecoder();
  return chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join("") + decoder.decode();
};

const unreadable = (reason: string): ForkSessionRowDetail => ({ type: "unreadable", reason });

const wholeLines = (text: string): string => text.slice(0, text.lastIndexOf("\n") + 1);

const readText = Effect.fn("fork.sessionImport.readText")(function* (
  filePath: string,
  sizeBytes: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  if (filePath.endsWith(".zst")) {
    const states = yield* fileSystem.stream(filePath).pipe(
      NodeStream.pipeThroughSimple(() => NodeZlib.createZstdDecompress()),
      Stream.scan(
        (): { readonly total: number; readonly chunk: Uint8Array } => ({
          total: 0,
          chunk: new Uint8Array(0),
        }),
        (state, chunk: Uint8Array) => ({
          total: state.total + chunk.byteLength,
          chunk,
        }),
      ),
      Stream.takeUntil((state) => state.total > FORK_ROW_DETAIL_MAX_BYTES),
      Stream.runCollect,
    );
    const text = decodeChunks(Array.from(states, (state) => state.chunk));
    const complete = (Array.from(states).at(-1)?.total ?? 0) <= FORK_ROW_DETAIL_MAX_BYTES;
    return { text: complete ? text : wholeLines(text.slice(0, PREFIX_BYTES)), complete };
  }
  if (sizeBytes <= FORK_ROW_DETAIL_MAX_BYTES) {
    return { text: yield* fileSystem.readFileString(filePath), complete: true };
  }
  const prefix = yield* Effect.scoped(
    Effect.flatMap(fileSystem.open(filePath), (file) => file.readAlloc(PREFIX_BYTES)),
  );
  return {
    text: wholeLines(decodeChunks(Option.toArray(prefix))),
    complete: false,
  } satisfies FileText;
});

const fallbackSessionId = (path: Path.Path, file: ForkMergedFile): string =>
  file.provider === "codex"
    ? (CODEX_ROLLOUT_ID_PATTERN.exec(file.primary.filePath)?.[1] ??
      path.basename(file.primary.filePath))
    : path.basename(file.primary.filePath).replace(/\.jsonl$/, "");

/** Title, first prompt, cwd, and message count of one session file. A row never fails. */
export const forkReadRowDetails = Effect.fn("fork.sessionImport.readRowDetails")(function* (
  file: ForkMergedFile,
) {
  const path = yield* Path.Path;
  const { primary } = file;
  const sessionId = fallbackSessionId(path, file);
  const lastActiveAtMs = primary.mtimeMs ?? 0;
  const base: ForkRowDetails = {
    sessionId,
    title: "",
    firstPrompt: "",
    cwd: null,
    messageCount: null,
    lastActiveAt:
      primary.mtimeMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(primary.mtimeMs)),
    detail: { type: "read" },
    codexSubagent: false,
  };
  if (primary.sizeBytes === 0) {
    return { ...base, detail: unreadable("The file is empty.") };
  }
  const read = yield* readText(primary.filePath, primary.sizeBytes).pipe(Effect.result);
  if (read._tag === "Failure") {
    return {
      ...base,
      detail: unreadable(
        `The file could not be read (${"reason" in read.failure ? read.failure.reason._tag : "unknown"}).`,
      ),
    } satisfies ForkRowDetails;
  }
  const lines = read.success.text.split("\n", MAX_RECORDS + 2);
  const tooManyRecords = lines.filter((line) => line.length > 0).length > MAX_RECORDS;
  const parsedText = tooManyRecords
    ? wholeLines(read.success.text.slice(0, PREFIX_BYTES))
    : read.success.text;
  const thread = parseAgentSessionTranscript({
    source: file.provider,
    providerInstanceId: primary.instanceId,
    fallbackSessionId: sessionId,
    lastActiveAtMs,
    contents: parsedText,
  });
  const facts = firstCwd(file.provider, lines);
  const partialReason = !read.success.complete
    ? "Larger than 256 MB. Details come from the first 1 MB."
    : tooManyRecords
      ? "More than 100,000 records. Message count unknown."
      : null;
  const detail: ForkSessionRowDetail =
    partialReason !== null
      ? { type: "partial", reason: partialReason }
      : thread === null
        ? unreadable("The file has no conversation that T3 can import.")
        : { type: "read" };
  return {
    ...base,
    sessionId: thread?.providerSessionId ?? sessionId,
    title: thread?.title ?? "",
    firstPrompt:
      thread?.messages
        .find((message) => message.role === "user")
        ?.text.slice(0, FIRST_PROMPT_CHARS) ?? "",
    cwd: facts.cwd,
    messageCount:
      thread === null || partialReason !== null
        ? null
        : thread.messages.length + thread.omittedMessageCount,
    detail,
    codexSubagent: facts.codexSubagent,
  } satisfies ForkRowDetails;
});
