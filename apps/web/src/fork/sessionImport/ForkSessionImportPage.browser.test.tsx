import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ForkSessionRow } from "@t3tools/contracts/forkSessionImport";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { type ForkCatalogState, emptyCatalogState, reduceCatalogEvent } from "./catalog.logic";
import { ForkSessionImportView, type ForkSessionImportViewProps } from "./ForkSessionImportView";

const personal = ProjectId.make("personal");
const work = ProjectId.make("work");
const projects = [
  { id: personal, title: "Personal app", workspaceRoot: "E:/Projects/Opened/app" },
  { id: work, title: "Work app", workspaceRoot: "E:/Projects/Opened/@pag/app" },
];
const instances = [
  { instanceId: "claudeAgent", displayName: "Claude Personal" },
  { instanceId: "claudeWork", displayName: "Claude Work" },
  { instanceId: "codex", displayName: "Codex" },
  { instanceId: "pi", displayName: "Pi" },
];

const instance = (instanceId: string) => ({
  instanceId: instanceId as ProviderInstanceId,
  filePath: `C:/home/${instanceId}/session.jsonl`,
});

const row = (key: string, patch: Partial<ForkSessionRow>): ForkSessionRow => ({
  key,
  provider: "claudeAgent",
  sessionId: `id-${key}`,
  filePath: `C:/home/${key}.jsonl`,
  title: `Session ${key}`,
  firstPrompt: `First prompt of ${key}`,
  cwd: "E:/Projects/Opened/app",
  lastActiveAt: "2026-12-01T12:00:00.000Z",
  sizeBytes: 4096,
  messageCount: 12,
  detail: { type: "read" },
  instances: [instance("claudeAgent")],
  imported: [],
  suggestedProjectId: personal,
  ...patch,
});

const rows = [
  row("claude", {
    title: "Fix the build",
    instances: [instance("claudeAgent"), instance("claudeWork")],
  }),
  row("codex", {
    provider: "codex",
    title: "Add a parser",
    cwd: "E:/Projects/Opened/@pag/app",
    instances: [instance("codex")],
    suggestedProjectId: work,
  }),
  row("pi", {
    provider: "pi",
    title: "Write the docs",
    cwd: "E:/Other/notes",
    instances: [instance("pi")],
    suggestedProjectId: null,
    imported: [
      {
        threadId: "import:pi:x" as never,
        instanceId: "pi" as never,
        projectId: personal,
        deleted: false,
      },
    ],
  }),
];

const catalogOf = (
  cuts: ForkCatalogState["done"] = { totalRows: 3, cuts: [] },
): ForkCatalogState => ({
  ...reduceCatalogEvent(emptyCatalogState, { type: "rows", rows }),
  done: cuts,
});

const viewProps = (
  patch: Partial<ForkSessionImportViewProps> = {},
): ForkSessionImportViewProps => ({
  catalog: catalogOf(),
  catalogError: null,
  projects,
  instances,
  presetProjectId: null,
  resolve: (items) =>
    Promise.resolve({
      items: items.map((item) => ({
        ...item,
        targetRoot:
          projects.find((project) => project.id === item.projectId)?.workspaceRoot ?? null,
        mode: "in-place" as const,
        guard: { type: "allowed" as const },
        problems: [],
        blocked: false,
      })),
    }),
  run: () => Promise.resolve({ outcomes: [] }),
  createProjectFromFolder: null,
  onRefresh: () => undefined,
  onOpenThread: () => undefined,
  ...patch,
});

describe("ForkSessionImportView", () => {
  it("lists one row per session and narrows the list with search, folder, and state", async () => {
    await using screen = await render(<ForkSessionImportView {...viewProps()} />, {
      router: false,
    });

    await expect.element(screen.getByText("Fix the build")).toBeVisible();
    await expect.element(screen.getByText("Add a parser")).toBeVisible();
    await expect.element(screen.getByText("Write the docs")).toBeVisible();
    await expect.element(screen.getByText("Imported into Personal app")).toBeVisible();

    await userEvent.fill(screen.getByLabelText("Search sessions"), "first prompt of codex");
    await expect.element(screen.getByText("Add a parser")).toBeVisible();
    await expect.element(screen.getByText("Fix the build")).not.toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("Search sessions"));

    await userEvent.fill(screen.getByLabelText("Folder"), "@pag");
    await expect.element(screen.getByText("1 of 3 sessions")).toBeVisible();
    await userEvent.clear(screen.getByLabelText("Folder"));
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByRole("button", { name: "New", exact: true }));
    await expect.element(screen.getByText("Write the docs")).not.toBeInTheDocument();
    await expect.element(screen.getByText("2 of 3 sessions")).toBeVisible();
  });

  it("selects all matching rows and sets the project of the selection", async () => {
    await using screen = await render(<ForkSessionImportView {...viewProps()} />, {
      router: false,
    });

    await userEvent.fill(screen.getByLabelText("Folder"), "Projects/Opened");
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByText("2 of 3 sessions")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Select all 2 matching" }));
    await expect.element(screen.getByText("2 selected")).toBeVisible();
    await userEvent.clear(screen.getByLabelText("Folder"));
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByLabelText("Select Write the docs")).not.toBeChecked();

    await userEvent.click(screen.getByLabelText("Set project for selection"));
    await userEvent.click(screen.getByRole("option", { name: /Work app/ }));
    await expect
      .element(screen.getByLabelText("Target project for Fix the build"))
      .toHaveTextContent("Work app");
    await expect
      .element(screen.getByLabelText("Target project for Write the docs"))
      .toHaveTextContent("Choose a project");
  });

  it("offers on each row only the instances that can see its file", async () => {
    await using screen = await render(<ForkSessionImportView {...viewProps()} />, {
      router: false,
    });

    await userEvent.click(screen.getByLabelText("Instance for Fix the build"));
    await expect.element(screen.getByRole("option", { name: "Claude Work" })).toBeVisible();
    await expect.element(screen.getByRole("option", { name: "Codex" })).not.toBeInTheDocument();
  });

  it("shows a refused row with its message and counts only allowed rows", async () => {
    const run = vi.fn(() =>
      Promise.resolve({
        outcomes: [
          {
            key: "codex",
            status: "imported" as const,
            threadId: "import:codex:id-codex" as never,
            copiedTo: null,
            message: null,
          },
        ],
      }),
    );
    const refusal = "Claude Personal may not work in E:/Projects/Opened/@pag";
    await using screen = await render(
      <ForkSessionImportView
        {...viewProps({
          run,
          resolve: (items) =>
            Promise.resolve({
              items: items.map((item) => ({
                ...item,
                targetRoot: "E:/Projects/Opened/@pag/app",
                mode: "in-place" as const,
                guard:
                  item.key === "claude"
                    ? { type: "refused" as const, message: refusal }
                    : { type: "allowed" as const },
                problems: [],
                blocked: false,
              })),
            }),
        })}
      />,
      { router: false },
    );

    await userEvent.click(screen.getByLabelText("Select Fix the build"));
    await userEvent.click(screen.getByLabelText("Select Add a parser"));
    await userEvent.click(screen.getByRole("button", { name: "Review import" }));
    await expect.element(screen.getByText(refusal)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Import 1 session" }));
    expect(run).toHaveBeenCalledWith({
      items: [{ key: "codex", instanceId: "codex", projectId: work }],
      expectedRoots: { [work]: "E:/Projects/Opened/@pag/app" },
    });
    await expect.element(screen.getByText("Import result")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open thread" })).toBeVisible();
    await expect.element(screen.getByText("Refused", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(refusal)).toBeVisible();
  });

  it("shows the files that the scan could not list", async () => {
    await using screen = await render(
      <ForkSessionImportView
        {...viewProps({
          catalog: catalogOf({
            totalRows: 3,
            cuts: [
              {
                provider: "codex",
                instanceId: "codex" as never,
                reason: "Permission denied.",
                count: 12,
              },
            ],
          }),
        })}
      />,
      { router: false },
    );

    await expect.element(screen.getByText("Some session files are not in the list")).toBeVisible();
    await expect
      .element(screen.getByText(/Codex, Codex: 12 files\. Permission denied\./))
      .toBeVisible();
  });

  it("creates a project from a folder and selects it", async () => {
    const created = ProjectId.make("created");
    const createProjectFromFolder = vi.fn(() => Promise.resolve(created));
    const props = viewProps({ createProjectFromFolder });
    await using screen = await render(<ForkSessionImportView {...props} />, { router: false });
    await screen.rerender(
      <ForkSessionImportView
        {...props}
        projects={[...projects, { id: created, title: "New folder", workspaceRoot: "E:/New" }]}
      />,
    );

    await userEvent.click(screen.getByLabelText("Target project for Write the docs"));
    await userEvent.click(screen.getByRole("option", { name: /New project from folder/ }));
    expect(createProjectFromFolder).toHaveBeenCalledOnce();
    await expect
      .element(screen.getByLabelText("Target project for Write the docs"))
      .toHaveTextContent("New folder");
  });
});
