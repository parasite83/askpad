import { open, readFile, unlink, stat } from "node:fs/promises";
import { AskpadError } from "./errors.js";

export interface LockOptions {
  /** A lock older than this is considered abandoned. */
  staleMs?: number;
  /** Give up waiting after this long. */
  timeoutMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run fn while holding an exclusive lock file (created with O_EXCL). */
export async function withLock<T>(lockPath: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
  const staleMs = opts.staleMs ?? 5000;
  const timeoutMs = opts.timeoutMs ?? 15000;
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const start = Date.now();
  let delay = 2;
  for (;;) {
    try {
      const fh = await open(lockPath, "wx");
      await fh.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token }));
      await fh.close();
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      await breakIfStale(lockPath, staleMs);
      if (Date.now() - start > timeoutMs) {
        throw new AskpadError("lock_timeout", `Could not get ${lockPath} within ${timeoutMs} ms. If no askpad process is running, delete that file.`);
      }
      await sleep(delay + Math.random() * delay);
      delay = Math.min(delay * 2, 50);
    }
  }
  try {
    return await fn();
  } finally {
    // Only remove the lock if it is still ours (it may have been judged stale and replaced).
    try {
      if ((await readFile(lockPath, "utf8")).includes(token)) await unlink(lockPath);
    } catch {
      /* already gone */
    }
  }
}

async function breakIfStale(lockPath: string, staleMs: number): Promise<void> {
  try {
    const s = await stat(lockPath);
    if (Date.now() - s.mtimeMs <= staleMs) return;
    const before = await readFile(lockPath, "utf8");
    // Re-check right before deleting so we do not remove a fresh lock taken in between.
    const s2 = await stat(lockPath);
    if (s2.mtimeMs !== s.mtimeMs || (await readFile(lockPath, "utf8")) !== before) return;
    await unlink(lockPath);
  } catch {
    /* vanished: fine */
  }
}
