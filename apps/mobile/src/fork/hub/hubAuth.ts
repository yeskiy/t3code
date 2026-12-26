import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const REQUEST_TIMEOUT = 15_000;

const FAILURE_TEXT = {
  unreachable: "The hub does not answer. Check the internet connection of this phone",
  "not-configured": "The hub has no Google sign-in yet. Turn it on in the settings of the hub",
  busy: "The hub got too many sign-in tries. Wait one minute, then try again",
  refused: "Google sign-in failed. Try again",
  "not-allowed": "This Google account has no access to the hub. Try another account",
  mismatch: "The sign-in answer did not match. Try again",
  unfinished: "The sign-in did not finish. Try again",
  "no-browser": "This phone has no browser for the sign-in. Install one, then try again",
  storage: "This phone could not save the sign-in. Try again",
} as const;

export type HubAuthFailure = keyof typeof FAILURE_TEXT;

/** The text is fixed for each failure, so that no code, session, or answer gets into a log. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- The app catches this error outside Effect.
export class HubAuthError extends Error {
  override readonly name = "HubAuthError";
  readonly failure: HubAuthFailure;

  constructor(failure: HubAuthFailure) {
    super(FAILURE_TEXT[failure]);
    this.failure = failure;
  }
}

export const HubSession = Schema.Struct({
  session: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  expiresAt: Schema.String.check(
    Schema.isMaxLength(64),
    Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
  ),
});
export type HubSession = typeof HubSession.Type;

const readSession = Schema.decodeUnknownOption(Schema.fromJsonString(HubSession));
const readRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Literal("sign_in") })),
);

export interface HubAuthParts {
  readonly url: string;
  /** It must obey `redirect`. The `fetch` of React Native does not. */
  readonly fetch: (url: string, init: RequestInit) => Promise<Pick<Response, "status" | "text">>;
}

/** The sign-in calls of the hub. Each of them rejects with `HubAuthError`. */
export function createHubAuth({ url, fetch }: HubAuthParts) {
  const send = async (target: string, init: RequestInit) => {
    try {
      const answer = await fetch(target, {
        ...init,
        credentials: "omit",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT),
      });
      return { status: answer.status, body: await answer.text() };
    } catch {
      throw new HubAuthError("unreachable");
    }
  };
  const session = async (path: string, init: RequestInit): Promise<HubSession> => {
    const { status, body } = await send(new URL(path, url).href, {
      ...init,
      method: "POST",
      redirect: "error",
    });
    if (status === 429) throw new HubAuthError("busy");
    // A proxy in front of the hub can also answer 401, and that says nothing about the session.
    if (status === 401 && Option.isSome(readRefusal(body))) throw new HubAuthError("refused");
    const answer = status === 200 ? Option.getOrNull(readSession(body)) : null;
    if (!answer) throw new HubAuthError("unreachable");
    return answer;
  };
  return {
    /** Asks for the address before the browser opens it, so that the app can show the failure. */
    checkStart: async (start: string): Promise<void> => {
      const { status, body } = await send(start, { method: "GET", redirect: "manual" });
      if (status >= 300 && status < 400) return;
      if (status === 429) throw new HubAuthError("busy");
      throw new HubAuthError(
        status === 503 && body.includes("not_configured") ? "not-configured" : "unreachable",
      );
    },
    exchange: (code: string, codeVerifier: string) =>
      session("/v1/auth/exchange", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, codeVerifier }),
      }),
    renew: (current: string) =>
      session("/v1/auth/renew", { headers: { authorization: `Bearer ${current}` } }),
  };
}
