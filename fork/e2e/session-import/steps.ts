/* oxlint-disable effecttsgo/node-builtin-import -- plain Node e2e script outside Effect. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Page } from "playwright";

import { claudeProjectSlug } from "../transcript-edit/fixtures.ts";
import type { FixtureProjects, SessionRun } from "./app.ts";
import { PERSONAL_PROMPT, PERSONAL_TITLE, WORK_TITLE, sha256 } from "./fixtures.ts";

export interface StepContext {
  readonly page: Page;
  readonly webUrl: string;
  readonly run: SessionRun;
  readonly projects: FixtureProjects;
  readonly shots: string;
  readonly step: (name: string, run: () => Promise<void>) => Promise<void>;
}

const expectText = async (page: Page, text: string | RegExp) => {
  await page.getByText(text).first().waitFor({ state: "visible" });
};

const pickProject = async (page: Page, label: string, title: string) => {
  await page.getByLabel(label).click();
  await page.getByRole("option", { name: new RegExp(`^${title}`) }).click();
};

const pickInstance = async (page: Page, label: string, name: string) => {
  await page.getByLabel(label).click();
  await page.getByRole("option", { name, exact: true }).click();
};

export const runSteps = async (ctx: StepContext) => {
  const { page, step, run } = ctx;
  const hashes = Object.fromEntries(
    Object.entries(run.files).map(([name, filePath]) => [name, sha256(filePath)]),
  );
  const shot = (name: string) =>
    page.screenshot({ path: NodePath.join(ctx.shots, `${name}.png`), fullPage: false });

  await step("1. the page lists each session file once", async () => {
    await page.goto(`${ctx.webUrl}/import-sessions`);
    await expectText(page, /^4 sessions$/);
    const rows = await page.getByRole("checkbox", { name: /^Select / }).count();
    if (rows !== 4) throw new Error(`Expected 4 rows, found ${rows}.`);
    await shot("01-list");
  });

  await step("2. the @pag session suggests Work app on Claude Work", async () => {
    const project = await page.getByLabel(`Target project for ${WORK_TITLE}`).textContent();
    const instance = await page.getByLabel(`Instance for ${WORK_TITLE}`).textContent();
    if (!project?.includes("Work app")) throw new Error(`Project is ${project}.`);
    if (!instance?.includes("Claude Work")) throw new Error(`Instance is ${instance}.`);
  });

  await step("3. the folder filter keeps the two personal sessions", async () => {
    await page.getByLabel("Folder").fill("personal");
    await page.keyboard.press("Escape");
    await expectText(page, "2 of 4 sessions");
    await shot("02-filtered");
    await page.getByLabel("Folder").fill("");
    await page.keyboard.press("Escape");
    await expectText(page, /^4 sessions$/);
  });

  await step("4. a copy to another project shows Copy to and Allowed", async () => {
    await pickProject(page, `Target project for ${PERSONAL_TITLE}`, "Import target");
    await page.getByLabel(`Select ${PERSONAL_TITLE}`).click();
    await page.getByRole("button", { name: "Review import" }).click();
    await expectText(page, "Copy to project folder");
    await expectText(page, "Allowed");
    await page.getByRole("button", { name: "Cancel" }).click();
  });

  await step("5. a guard refusal stays out of the import", async () => {
    await pickInstance(page, `Instance for ${PERSONAL_TITLE}`, "Claude Personal");
    await pickProject(page, `Target project for ${PERSONAL_TITLE}`, "Work app");
    await page.getByLabel("Select Review the personal parser").click();
    await expectText(page, "2 selected");
    await shot("03-selection");
    await page.getByRole("button", { name: "Review import" }).click();
    await expectText(page, /Its workspace guard denies the folder/);
    await page.getByRole("button", { name: "Import 1 session" }).waitFor();
    await shot("04-review-refused");
    await page.getByRole("button", { name: "Cancel" }).click();
  });

  await step("6. the import makes the threads and the copy", async () => {
    await pickProject(page, `Target project for ${PERSONAL_TITLE}`, "Import target");
    await page.getByRole("button", { name: "Review import" }).click();
    await page.getByRole("button", { name: "Import 2 sessions" }).click();
    await expectText(page, "Import result");
    const imported = await page.getByText("Imported", { exact: true }).count();
    if (imported < 2) throw new Error(`Expected 2 imported rows, found ${imported}.`);
    const copyFolder = NodePath.join(
      run.sessions.claude,
      "projects",
      claudeProjectSlug(run.sessions.target),
    );
    const copies = NodeFS.existsSync(copyFolder) ? NodeFS.readdirSync(copyFolder) : [];
    if (copies.filter((name) => name.endsWith(".jsonl")).length !== 1) {
      throw new Error(`Expected one copy in ${copyFolder}, found ${copies.join(", ")}.`);
    }
    await shot("05-result");
    await page
      .getByRole("row")
      .filter({ hasText: PERSONAL_TITLE })
      .getByRole("button", { name: "Open thread" })
      .click();
    await expectText(page, PERSONAL_PROMPT);
    await expectText(page, `Fixture answer 2 for ${PERSONAL_TITLE}`);
    await shot("06-thread");
  });

  await step("7. the original session files did not change", async () => {
    const changed = Object.entries(run.files).filter(
      ([name, filePath]) => sha256(filePath) !== hashes[name],
    );
    if (changed.length > 0) throw new Error(`Changed: ${changed.map(([name]) => name).join(", ")}`);
  });

  await step("8. a second import of the same session reports Already imported", async () => {
    await page.goto(`${ctx.webUrl}/import-sessions`);
    await expectText(page, /sessions$/);
    await page.getByRole("button", { name: "Imported", exact: true }).click();
    await page.getByLabel("Folder").fill("personal");
    await page.keyboard.press("Escape");
    await expectText(page, /^2 of 5 sessions$/);
    await pickProject(page, `Target project for ${PERSONAL_TITLE}`, "Import target");
    await page.getByLabel(`Select ${PERSONAL_TITLE}`).click();
    await page.getByRole("button", { name: "Review import" }).click();
    await page.getByRole("button", { name: "Import 1 session" }).click();
    await expectText(page, "Already imported");
    await page.getByRole("button", { name: "Done" }).click();
  });
};
