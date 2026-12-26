import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { RemoteEnvironmentAuthError } from "../../authorization/remote.ts";
import {
  type ConnectionAttemptError,
  ConnectionBlockedError,
  ConnectionTransientError,
} from "../../connection/model.ts";
import {
  RemoteEnvironmentAuthFetchError,
  type RemoteEnvironmentRequestError,
  RemoteEnvironmentAuthTimeoutError,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "../../rpc/http.ts";

const HUB_HOST = ".t3-hub.invalid";
const SHOWN_URL = "(hub)";
const NO_ANSWER = "This PC did not answer through the hub.";
const BAD_ANSWER = "This PC gave an unexpected answer through the hub.";

/** The name in this address is the route, which is a secret. */
export const hubOrigin = (route: string) => `https://${route}${HUB_HOST}`;

const isHubUrl = (url: string) => URL.canParse(url) && new URL(url).hostname.endsWith(HUB_HOST);

/** The address for an error. It does not name the route of a hub PC. */
export const shownRequestUrl = (url: string) => (isHubUrl(url) ? SHOWN_URL : url);

/** An error of the T3 contracts, which the PC sent as its answer. It explains what went wrong. */
const isPcReason = (cause: unknown): cause is Error =>
  cause instanceof Error &&
  "_tag" in cause &&
  !HttpClientError.isHttpClientError(cause) &&
  !cause.message.includes(HUB_HOST);

const hideRoute = (error: RemoteEnvironmentRequestError): RemoteEnvironmentRequestError => {
  switch (error._tag) {
    case "RemoteEnvironmentAuthTimeoutError":
      return new RemoteEnvironmentAuthTimeoutError({
        requestUrl: SHOWN_URL,
        timeoutMs: error.timeoutMs,
      });
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      return new RemoteEnvironmentAuthUndeclaredStatusError({
        requestUrl: SHOWN_URL,
        status: error.status,
      });
    case "RemoteEnvironmentAuthInvalidJsonError":
      return new RemoteEnvironmentAuthFetchError({ message: BAD_ANSWER, cause: "hub" });
    case "RemoteEnvironmentAuthFetchError":
      if (isPcReason(error.cause))
        return new RemoteEnvironmentAuthFetchError({
          message: error.cause.message,
          cause: error.cause,
        });
      return new RemoteEnvironmentAuthFetchError({
        message: NO_ANSWER,
        // The runtime reads this kind to check the connection. The request in it has no real URL.
        cause: new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request: HttpClientRequest.get(`https://hidden${HUB_HOST}`),
          }),
        }),
      });
    default:
      return error;
  }
};

/** Keeps the route of a hub PC out of the errors and the trace spans of a request. */
export const guardHubRequest =
  (requestUrl: string) =>
  <A, R>(request: Effect.Effect<A, RemoteEnvironmentRequestError, R>) =>
    isHubUrl(requestUrl)
      ? request.pipe(
          Effect.mapError(hideRoute),
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        )
      : request;

/** Gives null for an error that does not come from a guarded hub request. */
export function hubAttemptError(error: RemoteEnvironmentAuthError): ConnectionAttemptError | null {
  const at = { hop: "server", via: "direct" } as const;
  switch (error._tag) {
    case "RemoteEnvironmentAuthTimeoutError":
      return error.requestUrl === SHOWN_URL
        ? new ConnectionTransientError({ reason: "timeout", detail: NO_ANSWER, ...at })
        : null;
    case "RemoteEnvironmentAuthFetchError":
      return error.message === NO_ANSWER || error.message === BAD_ANSWER
        ? new ConnectionTransientError({ reason: "network", detail: error.message, ...at })
        : null;
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      if (error.requestUrl !== SHOWN_URL) return null;
      return error.status === 403
        ? new ConnectionBlockedError({
            reason: "permission",
            detail:
              "This PC does not know this phone. Select Add phone on the PC, then scan the new code.",
            ...at,
          })
        : new ConnectionTransientError({ reason: "remote-unavailable", detail: BAD_ANSWER, ...at });
    default:
      return null;
  }
}
