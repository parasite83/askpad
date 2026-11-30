import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import os from "node:os";
import { AskpadError } from "./errors.js";

export const DIR_NAME = ".askpad";

export interface FindOptions {
  /** Ignore the main-tree redirect in git worktrees. */
  local?: boolean;
}

/** Walk up from `from` to the nearest `.askpad`, following the worktree rule. Returns the .askpad directory. */
export function findAskpadDir(from: string, opts: FindOptions = {}): string {
  let dir = resolve(from);
  for (;;) {
    const candidate = join(dir, DIR_NAME);
    if (existsSync(join(candidate, "config.json"))) return redirectToMainTree(candidate, opts);
    const parent = dirname(dir);
    if (parent === dir) {
      throw new AskpadError("not_initialized", `No ${DIR_NAME}/ found in ${resolve(from)} or any parent folder. Run \`askpad init\` in the project root.`);
    }
    dir = parent;
  }
}

function redirectToMainTree(localDir: string, opts: FindOptions): string {
  if (opts.local) return localDir;
  try {
    const cfg = JSON.parse(readFileSync(join(localDir, "config.json"), "utf8")) as { useMainTree?: boolean };
    if (cfg.useMainTree === false) return localDir;
  } catch {
    return localDir; // a broken config is reported later, when it is actually read
  }
  const root = dirname(localDir);
  const gitDir = git(root, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!gitDir || !common || resolve(gitDir) === resolve(common)) return localDir;
  const mainDir = join(dirname(resolve(common)), DIR_NAME);
  return existsSync(join(mainDir, "config.json")) ? mainDir : localDir;
}

export function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** Who is making a change: explicit value, ASKPAD_ACTOR, git user.name, then the OS user. */
export function resolveActor(explicit?: string, cwd: string = process.cwd()): string {
  if (explicit) return explicit;
  if (process.env.ASKPAD_ACTOR) return process.env.ASKPAD_ACTOR;
  const name = git(cwd, ["config", "user.name"]);
  if (name) return name;
  try {
    return os.userInfo().username;
  } catch {
    return "unknown";
  }
}
