import { expect, it, vi } from "vite-plus/test";

import { createHubSignIn, parseHubAuthRedirect } from "./createHubSignIn";
import { HubAuthError } from "./hubAuth";

const REDIRECT = "t3fork://hub-auth";
const MISMATCH = "The sign-in answer did not match. Try again";
const session = { session: "s", expiresAt: "2027-01-10T00:00:00Z" };
const read = (link: string) => parseHubAuthRedirect(link, { redirect: REDIRECT, state: "s" });

it("reads the code, and a cancel at Google", () => {
  expect(read(`${REDIRECT}?code=c&state=s`)).toEqual({ code: "c" });
  expect(read(`${REDIRECT}?error=cancelled&state=s`)).toEqual({ code: null });
});

it.each([
  [`${REDIRECT}?code=c&state=other`, MISMATCH],
  [`${REDIRECT}?code=c`, MISMATCH],
  [`${REDIRECT}?state=s`, MISMATCH],
  [`${REDIRECT}?code=c&code=d&state=s`, MISMATCH],
  [`${REDIRECT}?code=c&state=s&state=s`, MISMATCH],
  ["other://hub-auth?code=c&state=s", MISMATCH],
  ["t3fork://hub-author?code=c&state=s", MISMATCH],
  ["t3fork://hub-auth/x?code=c&state=s", MISMATCH],
  [`${REDIRECT}?error=not_allowed&state=other`, MISMATCH],
  [
    `${REDIRECT}?error=not_allowed&state=s`,
    "This Google account has no access to the hub. Try another account",
  ],
  [`${REDIRECT}?error=failed&state=s`, "Google sign-in failed. Try again"],
  [`${REDIRECT}?error=%3Cb%3E&code=c&state=s`, "Google sign-in failed. Try again"],
])("refuses the return link %s", (link, text) => {
  expect(() => read(link)).toThrow(text);
});

function app(answer: (start: URL) => string | null = () => null) {
  const seed = { value: 0 };
  const opened: URL[] = [];
  const parts = {
    hubUrl: "https://hub.example.org",
    redirect: REDIRECT,
    randomBytes: (count: number) => new Uint8Array(count).fill(++seed.value),
    sha256: async (bytes: Uint8Array) =>
      new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    checkStart: vi.fn(async (_start: string) => {}),
    openBrowser: vi.fn(async (start: string, _redirect: string) => {
      opened.push(new URL(start));
      return answer(new URL(start));
    }),
    exchange: vi.fn(async (_code: string, _verifier: string) => session),
    save: vi.fn(async (_session: typeof session) => {}),
    wait: vi.fn(async (_milliseconds: number) => {}),
  };
  return { ...parts, opened, signIn: createHubSignIn(parts) };
}
const linkOf = (start: URL, query = "code=c") =>
  `${REDIRECT}?${query}&state=${start.searchParams.get("state")}`;

it("signs in with one exchange, also when the link arrives two times", async () => {
  const phone = app((start) => linkOf(start));
  expect(await phone.signIn.signIn()).toBe("signed-in");
  expect(await phone.signIn.receive(linkOf(phone.opened[0]!))).toBe("signed-in");
  expect(phone.exchange).toHaveBeenCalledTimes(1);
  expect(phone.save).toHaveBeenCalledExactlyOnceWith(session);
});

it("takes a link that Android gives to the app after the browser closed", async () => {
  const phone = app();
  phone.wait.mockImplementationOnce(
    async () => void phone.signIn.receive(linkOf(phone.opened[0]!)),
  );
  expect(await phone.signIn.signIn()).toBe("signed-in");
});

it("cancels without a link, and a later link of that sign-in still works", async () => {
  const phone = app();
  expect(await phone.signIn.signIn()).toBe("cancelled");
  expect(phone.exchange).not.toHaveBeenCalled();
  expect(await phone.signIn.receive(linkOf(phone.opened[0]!))).toBe("signed-in");
});

it("finishes the try whose tab the user completes, with its own verifier", async () => {
  const phone = app();
  await phone.signIn.signIn();
  phone.openBrowser.mockImplementationOnce(async () => linkOf(phone.opened[0]!));
  expect(await phone.signIn.signIn()).toBe("signed-in");
  expect(phone.exchange).toHaveBeenCalledTimes(1);
  const challenge = await phone.sha256(new TextEncoder().encode(phone.exchange.mock.calls[0]![1]));
  expect(Buffer.from(challenge).toString("base64url")).toBe(
    phone.opened[0]!.searchParams.get("code_challenge"),
  );
});

it("ends with an error when the browser returns another state", async () => {
  const phone = app(() => `${REDIRECT}?code=c&state=x`);
  await expect(phone.signIn.signIn()).rejects.toThrow(MISMATCH);
  expect(phone.exchange).not.toHaveBeenCalled();
});

it("ignores a link of another sign-in or of no sign-in", async () => {
  const phone = app();
  expect(phone.signIn.receive(`${REDIRECT}?code=c&state=x`)).toBeNull();
  await phone.signIn.signIn();
  expect(phone.signIn.receive(`${REDIRECT}?code=c&state=x`)).toBeNull();
  expect(phone.signIn.receive(`${REDIRECT}?code=c`)).toBeNull();
  expect(phone.signIn.receive("not a link")).toBeNull();
  expect(phone.exchange).not.toHaveBeenCalled();
});

it("opens no browser when the hub does not answer", async () => {
  const phone = app();
  phone.checkStart.mockRejectedValueOnce(new HubAuthError("unreachable"));
  await expect(phone.signIn.signIn()).rejects.toThrow("The hub does not answer");
  expect(phone.openBrowser).not.toHaveBeenCalled();
});
