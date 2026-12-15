/* oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- plain Node e2e script outside Effect. */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { claudeProjectSlug } from "../transcript-edit/fixtures.ts";

export const PERSONAL_SESSION_ID = "11111111-1111-4111-8111-111111111111";
export const WORK_SESSION_ID = "22222222-2222-4222-8222-222222222222";
export const CODEX_THREAD_ID = "019a0000-0000-7000-8000-00000000c0de";
export const PERSONAL_TITLE = "Personal fixture session";
export const WORK_TITLE = "Work fixture session";
export const PERSONAL_PROMPT = "Plan the personal release";

export interface SessionDirs {
  readonly root: string;
  readonly claude: string;
  readonly claudePag: string;
  readonly codex: string;
  readonly piSessions: string;
  readonly personal: string;
  readonly pagApp: string;
  readonly target: string;
  readonly other: string;
  readonly pagRoot: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const jsonl = (records: ReadonlyArray<unknown>) =>
  `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;

export const sha256 = (filePath: string) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(filePath)).digest("hex");

const write = (filePath: string, contents: string, modifiedAt: Date) => {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents, { flag: "wx" });
  NodeFS.utimesSync(filePath, modifiedAt, modifiedAt);
  return filePath;
};

const claudeSession = (input: {
  readonly id: string;
  readonly cwd: string;
  readonly title: string;
  readonly prompt: string;
  readonly at: Date;
  readonly turns: number;
}) =>
  jsonl([
    ...Array.from({ length: input.turns }, (_, index) => [
      {
        type: "user",
        cwd: input.cwd,
        sessionId: input.id,
        uuid: `${input.id.slice(0, 8)}-u-${index}`,
        timestamp: new Date(input.at.getTime() + index * 120_000).toISOString(),
        message: { role: "user", content: index === 0 ? input.prompt : `Next step ${index}` },
      },
      {
        type: "assistant",
        cwd: input.cwd,
        sessionId: input.id,
        uuid: `${input.id.slice(0, 8)}-a-${index}`,
        timestamp: new Date(input.at.getTime() + index * 120_000 + 60_000).toISOString(),
        message: {
          role: "assistant",
          content: [{ type: "text", text: `Fixture answer ${index} for ${input.title}` }],
        },
      },
    ]).flat(),
    { type: "custom-title", customTitle: input.title, sessionId: input.id },
  ]);

/** Makes the folders: two Claude homes that share one `projects` folder through a junction. */
export const makeSessionDirs = (root: string): SessionDirs => {
  const dirs = {
    root,
    claude: NodePath.join(root, "claude"),
    claudePag: NodePath.join(root, "claude-pag"),
    codex: NodePath.join(root, "codex"),
    piSessions: NodePath.join(root, "pi-sessions"),
    personal: NodePath.join(root, "ws", "personal"),
    pagRoot: NodePath.join(root, "ws", "@pag"),
    pagApp: NodePath.join(root, "ws", "@pag", "app"),
    target: NodePath.join(root, "ws", "target"),
    other: NodePath.join(root, "ws", "other"),
  };
  [dirs.personal, dirs.pagApp, dirs.target, dirs.other, dirs.piSessions].forEach((dir) =>
    NodeFS.mkdirSync(dir, { recursive: true }),
  );
  NodeFS.mkdirSync(NodePath.join(dirs.claude, "projects"), { recursive: true });
  NodeFS.mkdirSync(dirs.claudePag, { recursive: true });
  NodeFS.symlinkSync(
    NodePath.join(dirs.claude, "projects"),
    NodePath.join(dirs.claudePag, "projects"),
    "junction",
  );
  return dirs;
};

/** The provider instances and workspace guard of the run, in the shape of `settings.json`. */
export const fixtureSettings = (dirs: SessionDirs) => ({
  providerInstances: {
    claudeAgent: {
      driver: "claudeAgent",
      displayName: "Claude Personal",
      config: { homePath: dirs.claude },
      workspaceGuard: { deny: [dirs.pagRoot] },
    },
    claudeWork: {
      driver: "claudeAgent",
      displayName: "Claude Work",
      config: { homePath: dirs.claudePag },
      workspaceGuard: { allow: [dirs.pagRoot] },
    },
    codex: { driver: "codex", config: { homePath: dirs.codex } },
    pi: {
      driver: "pi",
      enabled: true,
      environment: [
        { name: "PI_CODING_AGENT_SESSION_DIR", value: dirs.piSessions, sensitive: false },
      ],
      config: {},
    },
  },
});

/** Writes the four sessions of the checklist and `extra` more Claude sessions for the list views. */
export const writeSessions = (dirs: SessionDirs, extra: number) => {
  const now = Date.now();
  const projects = NodePath.join(dirs.claude, "projects");
  const old = new Date(now - 400 * DAY_MS);
  const personal = write(
    NodePath.join(projects, claudeProjectSlug(dirs.personal), `${PERSONAL_SESSION_ID}.jsonl`),
    claudeSession({
      id: PERSONAL_SESSION_ID,
      cwd: dirs.personal,
      title: PERSONAL_TITLE,
      prompt: PERSONAL_PROMPT,
      at: old,
      turns: 3,
    }),
    old,
  );
  const workAt = new Date(now - 2 * DAY_MS);
  const work = write(
    NodePath.join(projects, claudeProjectSlug(dirs.pagApp), `${WORK_SESSION_ID}.jsonl`),
    claudeSession({
      id: WORK_SESSION_ID,
      cwd: dirs.pagApp,
      title: WORK_TITLE,
      prompt: "Fix the work build",
      at: workAt,
      turns: 2,
    }),
    workAt,
  );
  const codexAt = new Date(now - 5 * DAY_MS);
  const codex = write(
    NodePath.join(
      dirs.codex,
      "sessions",
      "2026",
      "12",
      "10",
      `rollout-2026-12-10T10-00-00-${CODEX_THREAD_ID}.jsonl`,
    ),
    jsonl([
      {
        type: "session_meta",
        timestamp: codexAt.toISOString(),
        payload: { id: CODEX_THREAD_ID, cwd: dirs.personal },
      },
      {
        type: "event_msg",
        timestamp: codexAt.toISOString(),
        payload: { type: "user_message", message: "Review the personal parser" },
      },
      {
        type: "response_item",
        timestamp: codexAt.toISOString(),
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "The parser looks good" }],
        },
      },
    ]),
    codexAt,
  );
  const piAt = new Date(now - 9 * DAY_MS);
  const pi = write(
    NodePath.join(dirs.piSessions, claudeProjectSlug(dirs.other), "2026-12-06_pi-fixture.jsonl"),
    jsonl([
      { type: "session", version: 3, id: "pi-fixture-1", cwd: dirs.other },
      {
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: piAt.toISOString(),
        message: { role: "user", content: [{ type: "text", text: "Sketch the notes layout" }] },
      },
      {
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: piAt.toISOString(),
        message: { role: "assistant", content: [{ type: "text", text: "Here is a layout" }] },
      },
    ]),
    piAt,
  );
  const folders = ["api", "web", "docs", "infra", "mobile", "tools"];
  Array.from({ length: extra }, (_, index) => {
    const id = `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`;
    const cwd = NodePath.join(dirs.root, "ws", "bulk", folders[index % folders.length]!);
    const at = new Date(now - index * 7 * 60 * 60 * 1000);
    return write(
      NodePath.join(projects, claudeProjectSlug(cwd), `${id}.jsonl`),
      claudeSession({
        id,
        cwd,
        title: `Bulk session ${index + 1} about ${folders[index % folders.length]}`,
        prompt: `Look at the ${folders[index % folders.length]} folder and list the next steps`,
        at,
        turns: 1 + (index % 5),
      }),
      at,
    );
  });
  return { personal, work, codex, pi };
};
