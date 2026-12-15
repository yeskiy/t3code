import { describe, expect, it } from "vite-plus/test";

import {
  addForkGuardRoot,
  cleanForkGuardRoot,
  forkGuardExceptionThreadIds,
  forkGuardParentFolder,
  removeForkGuardRoot,
} from "./workspaceGuardSettings.logic";

describe("cleanForkGuardRoot", () => {
  it.each([
    ["  E:\\Projects\\Opened\\@pag\\ ", "E:\\Projects\\Opened\\@pag"],
    ["e:/Projects//./x/../@pag/", "E:\\Projects\\@pag"],
    ["C:", "C:\\"],
    ["\\\\server\\share\\dir\\", "\\\\server\\share\\dir"],
    ["/home/me/./work/../src/", "/home/me/src"],
    ["/", "/"],
  ])("cleans %p", (raw, expected) => {
    expect(cleanForkGuardRoot(raw)).toBe(expected);
  });

  it.each(["", "relative/path", "./x", "~/projects"])("rejects %p", (raw) => {
    expect(cleanForkGuardRoot(raw)).toBeNull();
  });
});

describe("addForkGuardRoot", () => {
  it("adds a clean root and keeps the other list", () => {
    expect(addForkGuardRoot({ deny: ["D:\\x"] }, "allow", "e:\\work\\")).toEqual({
      kind: "ok",
      guard: { deny: ["D:\\x"], allow: ["E:\\work"] },
    });
  });

  it("rejects relative paths, duplicates, and a root in both lists", () => {
    expect(addForkGuardRoot(undefined, "deny", "work").kind).toBe("error");
    expect(addForkGuardRoot({ deny: ["E:\\Work"] }, "deny", "e:/work/")).toEqual({
      kind: "error",
      message: "This folder is already in the Deny list",
    });
    expect(addForkGuardRoot({ allow: ["E:\\Work"] }, "deny", "E:\\work")).toEqual({
      kind: "error",
      message: "This folder is in the Allow list. Remove it there first",
    });
  });
});

describe("removeForkGuardRoot", () => {
  it("drops an emptied list and the whole guard when both lists are gone", () => {
    expect(removeForkGuardRoot({ allow: ["/a", "/b"], deny: ["/c"] }, "allow", "/a")).toEqual({
      allow: ["/b"],
      deny: ["/c"],
    });
    expect(removeForkGuardRoot({ allow: ["/b"], deny: ["/c"] }, "allow", "/b")).toEqual({
      deny: ["/c"],
    });
    expect(removeForkGuardRoot({ deny: ["/c"] }, "deny", "/c")).toBeUndefined();
  });
});

describe("forkGuardExceptionThreadIds", () => {
  it("lists the threads that have an exception for the instance", () => {
    expect(
      forkGuardExceptionThreadIds(
        { t1: ["claudeWork"], t2: ["codex"], t3: ["codex", "claudeWork"], t4: null },
        "claudeWork",
      ),
    ).toEqual(["t1", "t3"]);
    expect(forkGuardExceptionThreadIds(undefined, "claudeWork")).toEqual([]);
  });
});

describe("forkGuardParentFolder", () => {
  it("walks up until the root", () => {
    expect(forkGuardParentFolder("E:\\Projects\\x")).toBe("E:\\Projects");
    expect(forkGuardParentFolder("E:\\Projects")).toBe("E:\\");
    expect(forkGuardParentFolder("E:\\")).toBeNull();
    expect(forkGuardParentFolder("/home/me")).toBe("/home");
    expect(forkGuardParentFolder("/")).toBeNull();
  });
});
