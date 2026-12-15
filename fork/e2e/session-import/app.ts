/* oxlint-disable effecttsgo/global-fetch, effecttsgo/node-builtin-import -- plain Node e2e script outside Effect. */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { type App, makeRunDirs, type RunDirs, startApp } from "../transcript-edit/app.ts";
import { fixtureSettings, makeSessionDirs, type SessionDirs, writeSessions } from "./fixtures.ts";

export interface SessionRun {
  readonly dirs: RunDirs;
  readonly sessions: SessionDirs;
  readonly files: ReturnType<typeof writeSessions>;
}

/** A fresh run folder with the fixture sessions and the instance settings. */
export const prepareRun = (base: string, extra: number): SessionRun => {
  const dirs = makeRunDirs(base);
  const sessions = makeSessionDirs(dirs.root);
  NodeFS.writeFileSync(
    NodePath.join(dirs.home, "userdata", "settings.json"),
    JSON.stringify(fixtureSettings(sessions), null, 2),
  );
  return { dirs, sessions, files: writeSessions(sessions, extra) };
};

export interface FixtureProjects {
  readonly personal: string;
  readonly work: string;
  readonly target: string;
}

/** Creates the three projects through the server API with a session token from the server CLI. */
export const createProjects = async (input: {
  readonly repo: string;
  readonly app: App;
  readonly run: SessionRun;
}): Promise<FixtureProjects> => {
  const issued = NodeChildProcess.spawnSync(
    process.execPath,
    [
      "apps/server/src/bin.ts",
      "auth",
      "session",
      "issue",
      "--token-only",
      "--label",
      "session-import-e2e",
      "--base-dir",
      input.run.dirs.home,
    ],
    { cwd: input.repo, encoding: "utf8", windowsHide: true },
  );
  if (issued.status !== 0)
    throw new Error(`The server CLI did not issue a session: ${issued.stderr}`);
  const token = issued.stdout.trim();
  const create = async (title: string, workspaceRoot: string) => {
    const projectId = NodeCrypto.randomUUID();
    const response = await fetch(`${input.app.serverUrl}/api/projects/mutate`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        type: "project.create",
        commandId: NodeCrypto.randomUUID(),
        projectId,
        title,
        workspaceRoot,
      }),
    });
    if (!response.ok) throw new Error(`project.create ${title}: HTTP ${response.status}`);
    return projectId;
  };
  return {
    personal: await create("Personal", input.run.sessions.personal),
    work: await create("Work app", input.run.sessions.pagApp),
    target: await create("Import target", input.run.sessions.target),
  };
};

export { startApp };
