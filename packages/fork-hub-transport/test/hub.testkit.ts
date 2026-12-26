// oxlint-disable effecttsgo/node-builtin-import -- Starts the hub binary for tests.
// oxlint-disable t3code/no-global-process-runtime -- The binary name depends on the real platform.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";

import type { TestHub } from "./broker.testkit.ts";

const execute = NodeUtil.promisify(NodeChildProcess.execFile);
const READY = "t3-fork-hub listening on ";
const EMAIL = "owner@example.com";

const binary =
  process.env.T3_FORK_HUB_BIN ??
  `E:/Projects/Opened/t3-hub/target/debug/t3-fork-hub${NodeOS.platform() === "win32" ? ".exe" : ""}`;

/** The reason to skip the hub tests, or null. The hub repository is private. */
export const hubMissing = NodeFS.existsSync(binary)
  ? null
  : "skipped: no hub binary, set T3_FORK_HUB_BIN to its path";

/** Adds a PC to the files of a stopped hub and gives its secret. */
export async function addPc(folder: string, name: string) {
  const pc = await execute(binary, ["new-pc", name]);
  NodeFS.appendFileSync(NodePath.join(folder, "pcs"), pc.stderr);
  return pc.stdout.trim();
}

/** Starts the real hub on 127.0.0.1 with one PC. Port 0 takes a free port. */
export async function startHub(port = 0, home?: string) {
  const folder = home ?? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-hub-"));
  const file = (name: string) => NodePath.join(folder, name);
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    T3_HUB_PCS_FILE: file("pcs"),
    T3_HUB_SESSION_KEY_FILE: file("session-key"),
    T3_HUB_ALLOWED_EMAILS: EMAIL,
  };
  if (!home) {
    await execute(binary, ["new-session-key", file("session-key")]);
    const pc = await execute(binary, ["new-pc", "desk"]);
    NodeFS.writeFileSync(file("pcs"), pc.stderr);
    NodeFS.writeFileSync(file("desk.secret"), pc.stdout, { mode: 0o600 });
  }
  const secret = NodeFS.readFileSync(file("desk.secret"), "utf8").trim();
  const session = (await execute(binary, ["mint-session", EMAIL], { env })).stdout.trim();
  const child = NodeChildProcess.spawn(binary, [], { env, stdio: ["ignore", "pipe", "ignore"] });
  const exited = NodeEvents.EventEmitter.once(child, "exit");
  const output: string[] = [];
  const url = await new Promise<string>((resolve, reject) => {
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      output.push(line);
      if (line.startsWith(READY)) resolve(line.slice(READY.length));
    });
    void exited.then(() => reject(new Error("The hub stopped before it was ready.")), reject);
  });
  return {
    url,
    route: secret.split("_")[1]!,
    secret,
    session,
    folder,
    output,
    /** Stops the hub and keeps its files, so that it can start again. */
    stop: async () => {
      child.kill();
      await exited;
    },
    close: async () => {
      child.kill();
      await exited;
      NodeFS.rmSync(folder, { recursive: true, force: true });
    },
  } satisfies TestHub & Record<string, unknown>;
}
