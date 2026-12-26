import * as Base64Url from "effect/encoding/Base64Url";

import { HubAuthError, type HubSession } from "./hubAuth";

// The browser can close before Android gives the return link to the app.
const LINK_GRACE = 1_000;

export type HubSignInResult = "signed-in" | "cancelled";

const single = (url: URL, name: string) => {
  const values = url.searchParams.getAll(name);
  return values.length === 1 ? values[0]! : null;
};

/** Reads the answer of the hub. A null code means that the user cancelled at Google. */
export function parseHubAuthRedirect(
  link: string,
  { redirect, state }: { readonly redirect: string; readonly state: string },
): { readonly code: string | null } {
  const url = link.startsWith(`${redirect}?`) && URL.canParse(link) ? new URL(link) : null;
  if (!url || single(url, "state") !== state) throw new HubAuthError("mismatch");
  if (url.searchParams.has("error")) {
    const error = single(url, "error");
    if (error === "cancelled") return { code: null };
    throw new HubAuthError(error === "not_allowed" ? "not-allowed" : "refused");
  }
  const code = single(url, "code");
  if (!code) throw new HubAuthError("mismatch");
  return { code };
}

export interface HubSignInParts {
  readonly hubUrl: string;
  readonly redirect: string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly sha256: (bytes: Uint8Array) => Promise<Uint8Array>;
  readonly checkStart: (start: string) => Promise<void>;
  /** Gives the return link, or null when the user comes back without one. */
  readonly openBrowser: (start: string, redirect: string) => Promise<string | null>;
  readonly exchange: (code: string, verifier: string) => Promise<HubSession>;
  readonly save: (session: HubSession) => Promise<void>;
  readonly wait: (milliseconds: number) => Promise<void>;
}

interface Attempt {
  readonly state: string;
  readonly verifier: string;
  /** Set by the first return link, so that a code goes to the hub once. */
  result: Promise<HubSignInResult> | null;
}

/** Google sign-in through the hub. The verifier stays in memory, so a stolen code has no use. */
export function createHubSignIn(parts: HubSignInParts) {
  // A tab of an earlier try can still be open, so each try of this process can finish.
  const attempts = new Map<string, Attempt>();

  const finish = (attempt: Attempt, link: string) => {
    attempt.result ??= (async () => {
      const { code } = parseHubAuthRedirect(link, { ...attempt, redirect: parts.redirect });
      if (code === null) return "cancelled";
      await parts.save(await parts.exchange(code, attempt.verifier));
      return "signed-in";
    })();
    return attempt.result;
  };

  const receive = (link: string): Promise<HubSignInResult> | null => {
    const attempt = URL.canParse(link) && attempts.get(single(new URL(link), "state") ?? "");
    return attempt ? finish(attempt, link) : null;
  };

  return {
    async signIn(): Promise<HubSignInResult> {
      const attempt: Attempt = {
        state: Base64Url.encode(parts.randomBytes(16)),
        verifier: Base64Url.encode(parts.randomBytes(32)),
        result: null,
      };
      attempts.set(attempt.state, attempt);
      const start = new URL("/v1/auth/start", parts.hubUrl);
      start.search = new URLSearchParams({
        redirect_uri: parts.redirect,
        code_challenge: Base64Url.encode(
          await parts.sha256(new TextEncoder().encode(attempt.verifier)),
        ),
        state: attempt.state,
      }).toString();
      await parts.checkStart(start.href);
      const link = await parts.openBrowser(start.href, parts.redirect);
      if (link !== null) return receive(link) ?? finish(attempt, link);
      await parts.wait(LINK_GRACE);
      return attempt.result ?? "cancelled";
    },
    /**
     * Takes a return link that Android gave to the app, also after the browser closed.
     * Gives null for a link of no sign-in of this app process.
     */
    receive,
  };
}
