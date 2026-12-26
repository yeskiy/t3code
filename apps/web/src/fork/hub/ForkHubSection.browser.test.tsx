import type { AuthAccessSnapshot } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  buildHubPairLink,
  type ForkHubPairResult,
  type ForkHubStatus,
  type ForkHubUpdateInput,
} from "@t3tools/contracts/forkHub";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { HUB_ERROR_TEXT, HUB_PROBLEM_TEXT } from "./forkHub.logic";
import { ForkHubPairDialog } from "./ForkHubPairDialog";
import { ForkHubSection, ForkHubView } from "./ForkHubSection";
import { useHubPairingState } from "./useForkHubPairing";

const SECRET = `t3pc_${"a".repeat(32)}_${"b".repeat(64)}`;
const ADDRESS = {
  hubUrl: "https://hub.example.test",
  route: "a".repeat(32),
  peerId: "A".repeat(52),
};
const connected: ForkHubStatus = {
  hubUrl: ADDRESS.hubUrl,
  enabled: true,
  hasSecret: true,
  phase: "connected",
  problem: null,
};
const notSetUp: ForkHubStatus = {
  hubUrl: "",
  enabled: false,
  hasSecret: false,
  phase: "off",
  problem: null,
};

const view = (status: ForkHubStatus, onUpdate = vi.fn(() => Promise.resolve(null))) => (
  <ForkHubView
    status={status}
    failed={false}
    onUpdate={onUpdate}
    onForget={() => Promise.resolve(null)}
    onAddPhone={() => {}}
  />
);

describe("ForkHubView", () => {
  it("sends the secret once, and shows an empty field after the save", async () => {
    const onUpdate = vi.fn((_input: ForkHubUpdateInput) =>
      Promise.resolve<string | null>(HUB_ERROR_TEXT.address),
    );
    const show = (status: ForkHubStatus) => (
      <ForkHubView
        status={status}
        failed={false}
        onUpdate={onUpdate}
        onForget={() => Promise.resolve(null)}
        onAddPhone={() => {}}
      />
    );
    await using screen = await render(show(notSetUp));
    const secret = screen.getByLabelText("PC secret");
    await userEvent.fill(screen.getByRole("textbox", { name: "Hub address" }), "hub.example.test");
    await userEvent.fill(secret, SECRET);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent(HUB_ERROR_TEXT.address);
    expect(screen.container.textContent).not.toContain(SECRET);

    onUpdate.mockResolvedValue(null);
    await userEvent.fill(screen.getByRole("textbox", { name: "Hub address" }), ADDRESS.hubUrl);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.rerender(show(connected));
    await expect.element(secret).toHaveValue("");
    await expect.element(secret).toHaveAttribute("placeholder", "Saved, type to replace");
    expect(onUpdate).toHaveBeenCalledTimes(2);
    const sent = onUpdate.mock.calls[1]![0];
    expect(Redacted.value(sent.secret!)).toBe(SECRET);
    expect(document.documentElement.outerHTML).not.toContain(SECRET);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(SECRET);

    await userEvent.click(screen.getByRole("switch", { name: "Connect to the hub" }));
    expect(onUpdate.mock.calls[2]![0]).toEqual({ hubUrl: ADDRESS.hubUrl, enabled: false });
  });

  it("shows one text for each problem", async () => {
    await using screen = await render(view(connected));
    await expect.element(screen.getByRole("button", { name: "Add phone" })).toBeEnabled();
    for (const problem of Object.keys(HUB_PROBLEM_TEXT) as Array<keyof typeof HUB_PROBLEM_TEXT>) {
      await screen.rerender(view({ ...connected, phase: "error", problem }));
      await expect.element(screen.getByText(HUB_PROBLEM_TEXT[problem])).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Add phone" })).toBeDisabled();
    }
  });
});

const snapshot = (links: ReadonlyArray<string>, sessions: ReadonlyArray<string>) =>
  ({
    pairingLinks: links.map((id) => ({ id })),
    clientSessions: sessions.map((sessionId) => ({ sessionId })),
  }) as unknown as AuthAccessSnapshot;

const pairResult = (id: string): ForkHubPairResult => ({
  id,
  url: buildHubPairLink(ADDRESS, `code-${id}`),
  expiresAt: DateTime.makeUnsafe(600_000),
});

function Pairing(source: Parameters<typeof useHubPairingState>[0]) {
  const { pairing, nowMs, create, close } = useHubPairingState(source);
  return (
    <>
      <button type="button" onClick={() => void create()}>
        Start
      </button>
      <ForkHubPairDialog
        pairing={pairing}
        nowMs={nowMs}
        onCreate={() => void create()}
        onClose={close}
      />
    </>
  );
}

const qrCode = page.getByRole("img", { name: "Pairing code. Scan it with your phone" });

describe("the pairing of a phone", () => {
  it("shows the code and its time, then removes it when the time ends", async () => {
    const revoke = vi.fn();
    const pair = vi.fn(() => Promise.resolve(pairResult("one")));
    const show = (nowMs: number) => (
      <Pairing access={snapshot(["one"], ["old"])} nowMs={nowMs} pair={pair} revoke={revoke} />
    );
    await using screen = await render(show(0));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await expect.element(qrCode).toBeVisible();
    await expect.element(page.getByText("Expires in 10m")).toBeVisible();
    await screen.rerender(show(600_000));
    await expect.element(page.getByText(/This code expired/)).toBeVisible();
    await expect.element(qrCode).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Create a new code" }));
    expect(pair).toHaveBeenCalledTimes(2);
  });

  it("revokes a code that nobody used after a close, an unmount, or a late answer", async () => {
    const revoke = vi.fn();
    const answers = [Promise.withResolvers<ForkHubPairResult>()];
    const pair = () => answers.at(-1)!.promise;
    await using screen = await render(
      <Pairing access={null} nowMs={0} pair={pair} revoke={revoke} />,
    );
    const start = screen.getByRole("button", { name: "Start" });
    const close = page.getByText("Close", { exact: true }).first();

    await userEvent.click(start);
    answers[0]!.resolve(pairResult("closed"));
    await expect.element(qrCode).toBeVisible();
    await userEvent.click(close);
    await expect.element(qrCode).not.toBeInTheDocument();
    expect(revoke.mock.calls).toEqual([["closed"]]);

    answers.push(Promise.withResolvers());
    await userEvent.click(start);
    await userEvent.click(close);
    answers[1]!.resolve(pairResult("late"));
    await vi.waitFor(() => expect(revoke.mock.calls).toEqual([["closed"], ["late"]]));
    expect(document.querySelector("svg[role=img]")).toBeNull();

    answers.push(Promise.withResolvers());
    await userEvent.click(start);
    answers[2]!.resolve(pairResult("unmounted"));
    await expect.element(qrCode).toBeVisible();
    await screen.unmount();
    expect(revoke).toHaveBeenLastCalledWith("unmounted");
  });

  it("says when the phone is added, also when the code leaves the list first", async () => {
    const show = (access: AuthAccessSnapshot) => (
      <Pairing
        access={access}
        nowMs={0}
        pair={() => Promise.resolve(pairResult("one"))}
        revoke={() => {}}
      />
    );
    await using screen = await render(show(snapshot([], ["old"])));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.rerender(show(snapshot(["one"], ["old"])));
    await expect.element(qrCode).toBeVisible();
    await screen.rerender(show(snapshot([], ["old"])));
    await expect.element(page.getByText(/This code no longer works/)).toBeVisible();
    await expect.element(qrCode).not.toBeInTheDocument();
    await screen.rerender(show(snapshot([], ["old", "new"])));
    await expect.element(page.getByText("Phone added")).toBeVisible();
    expect(document.documentElement.outerHTML).not.toContain("hub-pair");
  });

  it("shows the text of a failure, and offers another try", async () => {
    await using screen = await render(
      <Pairing
        access={null}
        nowMs={0}
        pair={() => Promise.resolve({ message: HUB_ERROR_TEXT["not-connected"] })}
        revoke={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await expect.element(page.getByText(HUB_ERROR_TEXT["not-connected"])).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });
});

describe("ForkHubSection", () => {
  it("shows nothing until the PC grants the right to manage access", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <p>The page</p>
        <ForkHubSection environmentId={EnvironmentId.make("environment-without-rights")} />
      </AppAtomRegistryProvider>,
    );
    await expect.element(screen.getByText("The page")).toBeVisible();
    expect(screen.container.textContent).toBe("The page");
  });
});
