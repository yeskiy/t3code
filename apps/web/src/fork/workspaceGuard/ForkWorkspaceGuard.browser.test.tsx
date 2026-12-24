/* oxlint-disable t3code/no-mock-soup-in-tests -- fork test from before the upstream mock ban. */
import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    settings: {
      providerInstances: {} as Record<string, unknown>,
      forkWorkspaceGuardExceptions: {} as Record<string, ReadonlyArray<string>>,
    },
    patches: [] as Array<Record<string, unknown>>,
  };
  return {
    state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => state.settings,
    set: (settings: typeof state.settings) => {
      state.settings = settings;
      listeners.forEach((listener) => listener());
    },
  };
});

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentSettings: (_environmentId: unknown, selector: (settings: unknown) => unknown) =>
    selector(useSyncExternalStore(store.subscribe, store.get)),
  useUpdateEnvironmentSettings:
    () =>
    (
      patch: { forkWorkspaceGuardExceptions: Record<string, ReadonlyArray<string> | null> },
      options?: { onSaved?: () => void },
    ) => {
      store.state.patches.push(patch);
      const next = Object.fromEntries(
        Object.entries({
          ...store.state.settings.forkWorkspaceGuardExceptions,
          ...patch.forkWorkspaceGuardExceptions,
        }).filter((entry): entry is [string, ReadonlyArray<string>] => entry[1] !== null),
      );
      store.set({ ...store.state.settings, forkWorkspaceGuardExceptions: next });
      options?.onSaved?.();
    },
}));

import { retainThreadOverlaysForThread } from "~/components/chat/threadOverlayRetention";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import {
  ForkWorkspaceGuardBadge,
  ForkWorkspaceGuardDialogHost,
  useForkWorkspaceGuardSend,
} from "./ForkWorkspaceGuard";

const ENVIRONMENT = EnvironmentId.make("env-1");
const THREAD_KEY = "env-1:thread-1";
const PAG = "/tmp/t3-guard/@pag";
const PERSONAL_PROJECT = { workspaceRoot: "/tmp/t3-guard/@yhive" };
const PAG_PROJECT = { workspaceRoot: `${PAG}/analytics` };

function Harness(props: {
  readonly instanceId: string;
  readonly onSend: () => void;
  readonly composerInstanceId?: string;
  readonly project?: { readonly workspaceRoot: string };
}) {
  const context = {
    environmentId: ENVIRONMENT,
    threadKey: THREAD_KEY,
    threadId: "thread-1",
    project: props.project ?? PERSONAL_PROJECT,
  };
  const composerInstanceId = props.composerInstanceId ?? props.instanceId;
  const send = useForkWorkspaceGuardSend(() => props.onSend(), {
    ...context,
    resolveInstanceId: () => composerInstanceId,
  });
  return (
    <RegistryContext value={appAtomRegistry}>
      <ForkWorkspaceGuardBadge {...context} instanceId={composerInstanceId} />
      <button type="button" onClick={() => send()}>
        Send
      </button>
      <ForkWorkspaceGuardDialogHost environmentId={ENVIRONMENT} threadKey={THREAD_KEY} />
    </RegistryContext>
  );
}

const reset = () => {
  retainThreadOverlaysForThread(null);
  store.state.patches.length = 0;
  store.set({
    providerInstances: {
      claudeAgent: {
        driver: "claudeAgent",
        displayName: "Personal",
        workspaceGuard: { deny: [PAG] },
      },
      claudeWork: { driver: "claudeAgent", displayName: "Work", workspaceGuard: { allow: [PAG] } },
    },
    forkWorkspaceGuardExceptions: {},
  });
};

describe("ForkWorkspaceGuard", () => {
  it("asks before a Work send outside the allowed folders, then adds the exception and sends", async () => {
    reset();
    const onSend = vi.fn();
    await using _screen = await render(<Harness instanceId="claudeWork" onSend={onSend} />, {
      router: false,
    });
    await expect.element(page.getByText("Work: blocked here")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    await expect
      .element(page.getByRole("heading", { name: "Run this thread on Work outside @pag?" }))
      .toBeVisible();
    expect(onSend).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
    expect(store.state.patches).toEqual([]);

    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Add exception and send" }));
    expect(store.state.patches).toEqual([
      { forkWorkspaceGuardExceptions: { "thread-1": ["claudeWork"] } },
    ]);
    expect(onSend).toHaveBeenCalledTimes(1);
    await expect.element(page.getByText("Work: exception")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it("removes the exception from the header badge", async () => {
    reset();
    store.set({
      ...store.state.settings,
      forkWorkspaceGuardExceptions: { "thread-1": ["claudeWork"] },
    });
    await using _screen = await render(<Harness instanceId="claudeWork" onSend={vi.fn()} />, {
      router: false,
    });
    await userEvent.click(page.getByRole("button", { name: "Work: exception" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Remove exception" }));
    expect(store.state.patches).toEqual([{ forkWorkspaceGuardExceptions: { "thread-1": null } }]);
    await expect.element(page.getByText("Work: blocked here")).toBeVisible();
  });

  it("shows the hard rule without an exception action and leaves the refusal to the server", async () => {
    reset();
    store.set({
      ...store.state.settings,
      providerInstances: {
        claudeAgent: {
          driver: "claudeAgent",
          displayName: "Personal",
          workspaceGuard: { deny: [PERSONAL_PROJECT.workspaceRoot] },
        },
      },
    });
    const onSend = vi.fn();
    await using _screen = await render(<Harness instanceId="claudeAgent" onSend={onSend} />, {
      router: false,
    });
    await expect.element(page.getByText("Personal: denied here")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Personal: denied here" }))
      .not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSend).toHaveBeenCalledTimes(1);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("sends without a dialog when the composer picks an allowed instance on a Work thread", async () => {
    reset();
    const onSend = vi.fn();
    await using _screen = await render(
      <Harness instanceId="claudeWork" composerInstanceId="claudeAgent" onSend={onSend} />,
      { router: false },
    );
    await expect.element(page.getByText("Personal", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Work: blocked here")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSend).toHaveBeenCalledTimes(1);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(store.state.patches).toEqual([]);
  });

  it("asks about the composer instance and adds the exception for it", async () => {
    reset();
    const onSend = vi.fn();
    await using _screen = await render(
      <Harness instanceId="claudeAgent" composerInstanceId="claudeWork" onSend={onSend} />,
      { router: false },
    );
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    await expect
      .element(page.getByRole("heading", { name: "Run this thread on Work outside @pag?" }))
      .toBeVisible();
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Add exception and send" }));
    expect(store.state.patches).toEqual([
      { forkWorkspaceGuardExceptions: { "thread-1": ["claudeWork"] } },
    ]);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("sends without a dialog when a Personal thread in @pag picks Work", async () => {
    reset();
    const onSend = vi.fn();
    await using _screen = await render(
      <Harness
        instanceId="claudeAgent"
        composerInstanceId="claudeWork"
        project={PAG_PROJECT}
        onSend={onSend}
      />,
      { router: false },
    );
    await expect.element(page.getByText("Work", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Personal: denied here")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSend).toHaveBeenCalledTimes(1);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("leaves a Personal send in @pag to the server deny rule, without a dialog", async () => {
    reset();
    const onSend = vi.fn();
    await using _screen = await render(
      <Harness
        instanceId="claudeWork"
        composerInstanceId="claudeAgent"
        project={PAG_PROJECT}
        onSend={onSend}
      />,
      { router: false },
    );
    await expect.element(page.getByText("Personal: denied here")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSend).toHaveBeenCalledTimes(1);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(store.state.patches).toEqual([]);
  });
});
