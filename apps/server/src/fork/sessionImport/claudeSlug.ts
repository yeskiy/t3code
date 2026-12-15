// The rule of functions `gl`, `rd`, and `eC` in the Claude Agent SDK 0.3.321 bundle.
const MAX_SLUG_LENGTH = 200;

const javaStringHash = (text: string): number =>
  Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)).reduce(
    (hash, code) => ((hash << 5) - hash + code) | 0,
    0,
  );

/** The Claude Code project folder name for a cwd. */
export const forkClaudeProjectSlug = (cwd: string): string =>
  ((slug) =>
    slug.length <= MAX_SLUG_LENGTH
      ? slug
      : `${slug.slice(0, MAX_SLUG_LENGTH)}-${Math.abs(javaStringHash(cwd)).toString(36)}`)(
    cwd.replace(/[^a-zA-Z0-9]/g, "-"),
  );
