import type * as HttpServerRequest from "effect/http/HttpServerRequest";

const HUB_HOST = /^[a-f0-9]{32}\.t3-hub\.invalid$/;

/** The host name of a hub request holds the route, so no request span may record its URL. */
export const isHubRequest = (request: HttpServerRequest.HttpServerRequest) =>
  HUB_HOST.test(request.headers.host ?? "");
