import { hubBuild } from "./hubBuild";

const HUB_ROUTES = /^[a-z][\w+.-]*:\/\/hub-(?:auth|pair)(?:[/?#]|$)/i;

/** Links that the hub code handles. React Navigation must not see them or their tokens. */
export const isHubLink = (url: string) => hubBuild() !== null && HUB_ROUTES.test(url);

/** Changes the scheme of this build to the scheme of T3, which the upstream patterns expect. */
export function asUpstreamLink(url: string): string {
  const scheme = hubBuild()?.scheme;
  return scheme && url.startsWith(`${scheme}:`) ? `t3code:${url.slice(scheme.length + 1)}` : url;
}
