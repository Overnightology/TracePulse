/**
 * The TracePulse version: major.minor from the repository's package.json, and as the patch the
 * number of commits, so every change that is committed shows a new version without anyone
 * bumping it. Bump major or minor in the root package.json by hand for releases that deserve it.
 *
 * The server stamps it on every analysis it makes; the web app's Vite config reads it too, for
 * the sidebar. Without git, a BUILD_VERSION.json written by the deployment is used, and
 * failing that package.json's own version.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Git = (args: string[]) => string | null;

const git: Git = (args) => {
  try {
    return execFileSync("git", args, { cwd: new URL(".", import.meta.url), encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};

export function appVersion(packageVersion: string, run: Git = git): SoftwareVersion {
  const count = run(["rev-list", "--count", "HEAD"]);
  const hash = run(["rev-parse", "--short", "HEAD"]);
  if (!count || !/^\d+$/.test(count)) return { version: packageVersion, commit: "" };
  const [major = "0", minor = "0"] = packageVersion.split(".");
  // Uncommitted changes are marked on the commit, which shows on hover, not in the number
  const dirty = run(["status", "--porcelain", "--untracked-files=no"]) ? "+changes" : "";
  return { version: `${major}.${minor}.${count}`, commit: `${hash ?? ""}${dirty}` };
}

export interface SoftwareVersion {
  version: string;
  commit: string; // short hash, "+changes" when the tree had uncommitted edits; empty without git
}

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * The version of the tree at `root`. A deployment ships a `git archive`, which has no history to
 * count, so it writes BUILD_VERSION.json ({version, commit}) beside package.json instead; that
 * file is used only when git cannot answer.
 */
export function readAppVersion(root: string = REPO_ROOT, run: Git = git): SoftwareVersion {
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")) as { version: string };
  const fromGit = appVersion(version, run);
  if (fromGit.commit) return fromGit;
  try {
    const stamped = JSON.parse(readFileSync(path.join(root, "BUILD_VERSION.json"), "utf-8")) as Partial<SoftwareVersion>;
    if (typeof stamped.version === "string" && /^\d+\.\d+\.\d+$/.test(stamped.version)) {
      return { version: stamped.version, commit: typeof stamped.commit === "string" ? stamped.commit : "" };
    }
  } catch {
    // No stamp, or an unreadable one: package.json's version is the honest fallback
  }
  return fromGit;
}
