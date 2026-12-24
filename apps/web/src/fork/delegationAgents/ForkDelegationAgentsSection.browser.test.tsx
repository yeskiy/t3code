import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ForkDelegationAgentsList } from "./ForkDelegationAgentsSection";

const agents = [
  {
    name: "researcher",
    description: "Read-only research.",
    provider: "claudeWork",
    roles: ["research"],
    limits: ["read-only" as const, "no-delegation" as const],
    skills: ["ste-base"],
    defaults: [{ driver: "claudeAgent", model: "claude-opus-5-5" }],
    instructionsBytes: 2048,
    body: "Research only.",
  },
  {
    name: "broken",
    description: "",
    roles: [],
    limits: [],
    skills: [],
    defaults: [],
    problem: "Agent file broken.md has no frontmatter.",
    broken: true,
  },
];
const instances = [
  {
    instanceId: "claudeWork",
    displayName: "Claude Work",
    driver: ProviderDriverKind.make("claudeAgent"),
  },
];

describe("ForkDelegationAgentsList", () => {
  it("shows cards, edits an agent, and blocks a role that another agent owns", async () => {
    const onSave = vi.fn(() => Promise.resolve(null));
    await using screen = await render(
      <ForkDelegationAgentsList
        state={{ kind: "ready", agents }}
        instances={instances}
        onSave={onSave}
        onRemove={() => Promise.resolve(null)}
      />,
      { router: false },
    );

    await expect.element(screen.getByText("Claude Work")).toBeVisible();
    await expect.element(screen.getByText("2.0 KB")).toBeVisible();
    await expect
      .element(screen.getByText("Agent file broken.md has no frontmatter."))
      .toBeVisible();

    await userEvent.click(screen.getByLabelText("Edit agent researcher"));
    await expect.element(screen.getByLabelText("Instructions")).toHaveValue("Research only.");
    await userEvent.fill(screen.getByLabelText("Description"), "Reads code.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({
      previousName: "researcher",
      agent: {
        name: "researcher",
        description: "Reads code.",
        provider: "claudeWork",
        roles: ["research"],
        limits: ["read-only", "no-delegation"],
        skills: ["ste-base"],
        defaults: [{ driver: "claudeAgent", model: "claude-opus-5-5" }],
        body: "Research only.",
      },
    });
  });

  it("validates a new agent inline and shows a server error", async () => {
    const onSave = vi.fn(() => Promise.resolve("Role research is in more than one agent."));
    await using screen = await render(
      <ForkDelegationAgentsList
        state={{ kind: "ready", agents }}
        instances={instances}
        onSave={onSave}
        onRemove={() => Promise.resolve(null)}
      />,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "New agent" }));
    await expect.element(screen.getByText("Used by researcher")).toBeVisible();
    await userEvent.fill(screen.getByLabelText("Name"), "Bad Name");
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await expect
      .element(
        screen.getByText(
          "Use 1 to 40 lowercase letters, digits, or hyphens, starting with a letter",
        ),
      )
      .toBeVisible();
    expect(onSave).not.toHaveBeenCalled();

    await userEvent.fill(screen.getByLabelText("Name"), "tester");
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    await expect
      .element(screen.getByText("Role research is in more than one agent."))
      .toBeVisible();
  });

  it("deletes a broken agent after a confirm", async () => {
    const onRemove = vi.fn(() => Promise.resolve(null));
    await using screen = await render(
      <ForkDelegationAgentsList
        state={{ kind: "ready", agents }}
        instances={instances}
        onSave={() => Promise.resolve(null)}
        onRemove={onRemove}
      />,
      { router: false },
    );

    await userEvent.click(screen.getByLabelText("Edit agent broken"));
    await expect.element(screen.getByText("Delete agent broken?")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onRemove).toHaveBeenCalledWith("broken");
  });

  it("shows the empty state", async () => {
    await using screen = await render(
      <ForkDelegationAgentsList
        state={{ kind: "ready", agents: [] }}
        instances={[]}
        onSave={() => Promise.resolve(null)}
        onRemove={() => Promise.resolve(null)}
      />,
      { router: false },
    );
    await expect.element(screen.getByText("No agents yet")).toBeVisible();
  });
});
