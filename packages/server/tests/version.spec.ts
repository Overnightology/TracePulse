import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appVersion, readAppVersion } from "../src/version.js";

describe("appVersion", () => {
  const git = (answers: Record<string, string | null>) => (args: string[]) => answers[args[0]] ?? null;

  it("takes major.minor from package.json and the commit count as the patch", () => {
    expect(appVersion("2.0.0", git({ "rev-list": "57", "rev-parse": "e7957f9", status: "" }))).toEqual({ version: "2.0.57", commit: "e7957f9" });
    expect(appVersion("2.1.4", git({ "rev-list": "58", "rev-parse": "abc1234", status: "" })).version).toBe("2.1.58");
  });

  it("marks uncommitted changes on the commit, not in the version", () => {
    expect(appVersion("2.0.0", git({ "rev-list": "57", "rev-parse": "e7957f9", status: " M README.md" }))).toEqual({ version: "2.0.57", commit: "e7957f9+changes" });
  });

  it("falls back to package.json without git", () => {
    expect(appVersion("2.0.0", () => null)).toEqual({ version: "2.0.0", commit: "" });
  });
});

describe("readAppVersion", () => {
  it("reads the repository's version", () => {
    expect(readAppVersion().version).toMatch(/^2\.0\.\d+$/);
  });

  it("reads the version the deployment stamped when there is no git, as in a git archive", () => {
    const root = mkdtempSync(path.join(tmpdir(), "tp-version-"));
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2.0.0" }));
    const noGit = () => null;
    expect(readAppVersion(root, noGit)).toEqual({ version: "2.0.0", commit: "" });
    writeFileSync(path.join(root, "BUILD_VERSION.json"), JSON.stringify({ version: "2.0.64", commit: "ab71e73" }));
    expect(readAppVersion(root, noGit)).toEqual({ version: "2.0.64", commit: "ab71e73" });
    writeFileSync(path.join(root, "BUILD_VERSION.json"), "{ broken");
    expect(readAppVersion(root, noGit)).toEqual({ version: "2.0.0", commit: "" });
  });
});
