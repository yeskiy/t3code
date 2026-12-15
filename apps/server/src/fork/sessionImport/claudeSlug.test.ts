import { describe, expect, it } from "@effect/vitest";

import { forkClaudeProjectSlug } from "./claudeSlug.ts";

// The 32-bit Java string hash of functions `eC` in the Claude Agent SDK 0.3.321 bundle.
const sdkHash = (text: string) =>
  Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)).reduce(
    (hash, code) => ((hash << 5) - hash + code) | 0,
    0,
  );

describe("forkClaudeProjectSlug", () => {
  it("replaces every character that is not a letter or a digit with a hyphen", () => {
    expect(forkClaudeProjectSlug("E:\\Projects\\Opened\\@pag\\x")).toBe(
      "E--Projects-Opened--pag-x",
    );
    expect(forkClaudeProjectSlug("C:\\Users\\u\\My Project")).toBe("C--Users-u-My-Project");
    expect(forkClaudeProjectSlug("C:\\Users\\u\\.t3\\scratch")).toBe("C--Users-u--t3-scratch");
  });

  it("cuts a long name to 200 characters and adds the base-36 hash of the full path", () => {
    const cwd = `C:\\${"deep\\".repeat(51)}end`;
    expect(cwd.length).toBeGreaterThan(200);
    const slug = forkClaudeProjectSlug(cwd);
    expect(slug).toBe(
      `${cwd.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200)}-${Math.abs(sdkHash(cwd)).toString(36)}`,
    );
    expect(slug.slice(0, 200)).toHaveLength(200);
  });

  it("hashes UTF-16 code units like the SDK", () => {
    const cwd = `C:\\${"x".repeat(200)}\\\u{1F600}`;
    expect(forkClaudeProjectSlug(cwd).endsWith(`-${Math.abs(sdkHash(cwd)).toString(36)}`)).toBe(
      true,
    );
  });
});
