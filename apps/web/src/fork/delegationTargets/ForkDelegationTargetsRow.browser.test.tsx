import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ForkDelegationTargetsRow } from "./ForkDelegationTargetsRow";

const claudeWork = ProviderInstanceId.make("claudeWork");
const codex = ProviderInstanceId.make("codex");
const options = [
  {
    instanceId: claudeWork,
    displayName: "Claude Work",
    driver: ProviderDriverKind.make("claudeAgent"),
  },
  { instanceId: codex, displayName: "Codex", driver: ProviderDriverKind.make("codex") },
];

describe("ForkDelegationTargetsRow", () => {
  it("switches modes, toggles instances, and removes stored ids that no longer exist", async () => {
    const onCommit = vi.fn();
    const props = {
      idPrefix: "provider-instance-claudeWork",
      options,
      selfInstanceId: claudeWork,
      onCommit,
    };

    await using screen = await render(<ForkDelegationTargetsRow {...props} value={undefined} />, {
      router: false,
    });

    await expect
      .element(screen.getByText("This instance can delegate to any provider instance"))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Selected" }));
    expect(onCommit).toHaveBeenLastCalledWith([claudeWork, codex]);

    await screen.rerender(
      <ForkDelegationTargetsRow
        {...props}
        value={[codex, ProviderInstanceId.make("removedInstance")]}
      />,
    );
    await expect.element(screen.getByText("This instance", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Instance not found")).toBeVisible();
    await userEvent.click(screen.getByRole("checkbox").first());
    expect(onCommit).toHaveBeenLastCalledWith([
      codex,
      ProviderInstanceId.make("removedInstance"),
      claudeWork,
    ]);
    await userEvent.click(screen.getByLabelText("Remove removedInstance"));
    expect(onCommit).toHaveBeenLastCalledWith([codex]);

    await screen.rerender(<ForkDelegationTargetsRow {...props} value={[]} />);
    await expect.element(screen.getByText("This instance cannot delegate")).toBeVisible();
    await userEvent.click(screen.getByLabelText("Allow any delegation target"));
    expect(onCommit).toHaveBeenLastCalledWith(undefined);
  });
});
