import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ForkWorkspaceGuardFields } from "./ForkWorkspaceGuardSection";

describe("ForkWorkspaceGuardFields", () => {
  it("adds a project root, rejects a root in both lists, and removes roots and exceptions", async () => {
    const onCommit = vi.fn();
    const onRemoveException = vi.fn();
    const props = {
      idPrefix: "provider-instance-claudeWork",
      projects: [{ title: "pag", workspaceRoot: "E:\\Projects\\Opened\\@pag" }],
      exceptions: [{ threadId: "thread-1", title: "Fix login", project: "scratch" }],
      canChooseFolder: true,
      onCommit,
      onChooseFolder: () => Promise.resolve(null),
      onBrowseFolder: vi.fn(),
      onRemoveException,
    };

    await using screen = await render(<ForkWorkspaceGuardFields {...props} guard={undefined} />, {
      router: false,
    });

    await expect.element(screen.getByText("No denied folders")).toBeVisible();
    await userEvent.click(screen.getByLabelText("Add a folder to Allow"));
    await userEvent.click(screen.getByRole("menuitem", { name: /pag/ }));
    expect(onCommit).toHaveBeenLastCalledWith({ allow: ["E:\\Projects\\Opened\\@pag"] });

    await screen.rerender(
      <ForkWorkspaceGuardFields {...props} guard={{ allow: ["E:\\Projects\\Opened\\@pag"] }} />,
    );
    await userEvent.click(screen.getByLabelText("Add a folder to Deny"));
    await userEvent.click(screen.getByRole("menuitem", { name: /pag/ }));
    await expect
      .element(screen.getByText("This folder is in the Allow list. Remove it there first"))
      .toBeVisible();
    expect(onCommit).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByLabelText("Remove E:\\Projects\\Opened\\@pag"));
    expect(onCommit).toHaveBeenLastCalledWith(undefined);

    await userEvent.click(screen.getByLabelText("Remove the exception for Fix login"));
    expect(onRemoveException).toHaveBeenCalledWith("thread-1");
  });
});
