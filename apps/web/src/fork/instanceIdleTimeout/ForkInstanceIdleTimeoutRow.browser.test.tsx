import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ForkInstanceIdleTimeoutRow } from "./ForkInstanceIdleTimeoutRow";

describe("ForkInstanceIdleTimeoutRow", () => {
  it("shows the 60 minute default, commits typed and stepped minutes, and resets", async () => {
    const onCommit = vi.fn();
    const props = { idPrefix: "provider-instance-claudeAgent", onCommit };

    await using screen = await render(<ForkInstanceIdleTimeoutRow {...props} value={undefined} />, {
      router: false,
    });

    const input = screen.getByLabelText("Keep idle process, in minutes");
    await expect.element(input).toHaveValue("");
    await expect.element(screen.getByText("Default: 60 minutes")).toBeVisible();

    await userEvent.fill(input, "90");
    await userEvent.keyboard("{Enter}");
    expect(onCommit).toHaveBeenLastCalledWith(90);

    await screen.rerender(<ForkInstanceIdleTimeoutRow {...props} value={90} />);
    await expect.element(input).toHaveValue("90");
    await userEvent.click(screen.getByLabelText("Increase idle time"));
    expect(onCommit).toHaveBeenLastCalledWith(95);

    await screen.rerender(<ForkInstanceIdleTimeoutRow {...props} value={95} />);
    await userEvent.click(screen.getByLabelText("Use the default idle time"));
    expect(onCommit).toHaveBeenLastCalledWith(undefined);
  });
});
