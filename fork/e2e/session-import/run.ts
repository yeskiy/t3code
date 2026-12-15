#!/usr/bin/env node
/* oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- plain Node e2e script outside Effect. */
// Usage: node fork/e2e/session-import/run.ts [--headed] [--dir <folder>] [--port-offset <n>]
//   [--extra <n>] [--serve]. --serve keeps the app open and prints the pairing link.
// Starts the dev stack on a fresh home with fixture sessions and checks the import page. No model calls.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { createProjects, prepareRun, startApp } from "./app.ts";
import { runSteps } from "./steps.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    headed: { type: "boolean", default: false },
    serve: { type: "boolean", default: false },
    extra: { type: "string", default: "0" },
    dir: { type: "string", default: process.env.T3FORK_E2E_DIR ?? "E:/t3fork/e2e/session-import" },
    "port-offset": { type: "string", default: "4300" },
  },
});

const repo = NodePath.resolve(import.meta.dirname, "../../..");
const run = prepareRun(values.dir, Number(values.extra));
const logFile = NodePath.join(run.dirs.root, "e2e.log");
const log = (line: string) => {
  NodeFS.appendFileSync(logFile, `${line}\n`);
  process.stdout.write(`${line}\n`);
};
log(`e2e folder: ${run.dirs.root}`);
const app = await startApp({
  repo,
  dirs: run.dirs,
  portOffset: Number(values["port-offset"]),
  log,
});
const projects = await createProjects({ repo, app, run }).catch((error: unknown) => {
  app.stop();
  throw error;
});
log(`projects: ${JSON.stringify(projects)}`);

if (values.serve) {
  log(`SERVE ${app.pairUrl}`);
  process.on("SIGINT", () => {
    app.stop();
    process.exit(0);
  });
  await new Promise(() => undefined);
}

const playwright = NodeModule.createRequire(NodePath.join(repo, "apps/web/package.json"))(
  "playwright",
) as typeof import("playwright");
const shots = NodePath.join(run.dirs.root, "shots");
NodeFS.mkdirSync(shots);
const results: Array<{ readonly name: string; readonly ok: boolean }> = [];
const browser = await playwright.chromium.launch({ headless: !values.headed });
const exitCode = await (async () => {
  try {
    const page = await (
      await browser.newContext({ viewport: { width: 1440, height: 900 } })
    ).newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(app.pairUrl);
    await page.waitForURL((url) => !url.pathname.startsWith("/pair"), { timeout: 60_000 });
    await runSteps({
      page,
      webUrl: app.webUrl,
      run,
      projects,
      shots,
      step: async (name, body) => {
        const started = Date.now();
        try {
          await body();
          results.push({ name, ok: true });
          log(`PASS ${name} (${Date.now() - started} ms)`);
        } catch (error) {
          results.push({ name, ok: false });
          log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
          await page.screenshot({ path: NodePath.join(shots, "failure.png") });
          throw error;
        }
      },
    });
    return 0;
  } catch (error) {
    log(`ERROR ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return 1;
  } finally {
    await browser.close();
    app.stop();
  }
})();

log(
  `${exitCode === 0 ? "PASSED" : "FAILED"}: ${results.filter((result) => result.ok).length} of ${results.length} steps. Log: ${logFile}`,
);
process.exit(exitCode);
