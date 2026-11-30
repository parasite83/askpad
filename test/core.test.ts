import { mkdtemp, readFile, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AskpadError, DIR_NAME, Store, filterQuestions, findAskpadDir, initStore, parseLog, replay, withLock } from "../src/core/index.js";

let root: string;
let store: Store;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "askpad-"));
  store = new Store(await initStore(root));
});

const auth = { title: "Which auth library?", suggestions: [{ label: "Lucia" }, { label: "Auth.js" }], recommended: { key: "a", reason: "lighter" }, categories: ["architecture"] };

describe("init", () => {
  it("creates files and union-merge attribute (idempotent)", async () => {
    expect(await readFile(join(root, ".askpad/.gitignore"), "utf8")).toBe("data.lock\n");
    expect(await readFile(join(root, ".gitattributes"), "utf8")).toBe(".askpad/data.jsonl merge=union\n");
    await expect(initStore(root)).rejects.toMatchObject({ code: "already_initialized" });
  });
  it("finds .askpad from a subfolder", async () => {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(root, "a/b"), { recursive: true });
    expect(findAskpadDir(join(root, "a/b"))).toBe(join(root, DIR_NAME));
  });
  it("errors helpfully when not initialized", async () => {
    const empty = await mkdtemp(join(tmpdir(), "askpad-none-"));
    expect(() => findAskpadDir(empty)).toThrow(/askpad init/);
  });
});

describe("questions", () => {
  it("creates with auto keys and replays the state", async () => {
    const [q] = await store.create(auth, "claude");
    expect(q!.id).toMatch(/^Q-[a-z2-7]{4}$/);
    expect(q!.suggestions.map((s) => s.key)).toEqual(["a", "b"]);
    const state = await store.load();
    expect(state.questions).toHaveLength(1);
    expect(state.questions[0]).toMatchObject({ status: "open", createdBy: "claude", mode: "single" });
  });

  it("validates input", async () => {
    await expect(store.create({ title: " " }, "x")).rejects.toThrow(/title/);
    await expect(store.create({ title: "t", recommended: { key: "z" } }, "x")).rejects.toThrow(/recommended/);
    await expect(store.create({ title: "t", suggestions: [{ key: "a", label: "x" }, { key: "a", label: "y" }] }, "x")).rejects.toThrow(/Duplicate/);
    await expect(store.create([{ title: "ok" }, { title: "" }], "x")).rejects.toThrow(/item 1/);
    expect((await store.load()).questions).toHaveLength(0); // batch is all-or-nothing
  });

  it("answer -> apply -> reopen keeps the answer", async () => {
    const [q] = await store.create(auth, "claude");
    await store.answer([q!.id], { selected: ["a"], note: "if OIDC" }, "zoltan");
    let cur = (await store.load()).byId.get(q!.id)!;
    expect(cur).toMatchObject({ status: "answered", answer: { selected: ["a"], other: null, note: "if OIDC" } });
    await store.setStatus([q!.id], "applied", "claude");
    await expect(store.answer([q!.id], { selected: ["b"] }, "z")).rejects.toThrow(/reopen/);
    await store.setStatus([q!.id], "open", "z");
    cur = (await store.load()).byId.get(q!.id)!;
    expect(cur.status).toBe("open");
    expect(cur.answer?.selected).toEqual(["a"]);
  });

  it("enforces status flow and answer validity", async () => {
    const [q] = await store.create(auth, "c");
    await expect(store.setStatus([q!.id], "applied", "c")).rejects.toThrow(/only answered/);
    await expect(store.answer([q!.id], { selected: ["zz"] }, "c")).rejects.toThrow(/unknown suggestion/);
    await expect(store.answer([q!.id], { selected: ["a", "b"] }, "c")).rejects.toThrow(/single-choice/);
    await store.setStatus([q!.id], "later", "c");
    await expect(store.setStatus([q!.id], "later", "c")).rejects.toThrow(/only open/);
  });

  it("supports multiple choice, other text, and note-only", async () => {
    const [q] = await store.create({ ...auth, mode: "multiple" }, "c");
    await store.answer([q!.id], { selected: ["a", "b"], other: "also X" }, "c");
    expect((await store.load()).questions[0]!.answer).toMatchObject({ selected: ["a", "b"], other: "also X" });
    const [r] = await store.create({ title: "n" }, "c");
    await store.answer([r!.id], { note: "thinking" }, "c");
    expect((await store.load()).byId.get(r!.id)).toMatchObject({ status: "open", answer: { note: "thinking" } });
    await store.answer([q!.id], {}, "c"); // clearing the choice reopens, keeps nothing
    expect((await store.load()).byId.get(q!.id)).toMatchObject({ status: "open" });
  });

  it("updates fields; null clears optional ones", async () => {
    const [q] = await store.create({ ...auth, context: "ctx", source: "a.md" }, "c");
    await store.update([q!.id], { title: "New", context: null }, "c");
    const cur = (await store.load()).byId.get(q!.id)!;
    expect(cur.title).toBe("New");
    expect(cur.context).toBeUndefined();
    expect(cur.source).toBe("a.md");
    await expect(store.update([q!.id], { suggestions: [{ key: "z", label: "only" }] }, "c")).rejects.toThrow(/recommended key/);
  });

  it("rename keeps the old id as an alias; unique prefixes resolve", async () => {
    const [q] = await store.create(auth, "c");
    const old = q!.id;
    const r = await store.rename(old, "Q-auth-library", "c");
    expect(r.id).toBe("Q-auth-library");
    const s = await store.load();
    expect(s.byId.get(old)).toBe(s.byId.get("Q-auth-library"));
    await store.answer([old], { selected: ["a"] }, "c"); // via alias
    await store.create({ title: "other" }, "c");
    await store.answer(["Q-auth"], { selected: ["b"] }, "c"); // via prefix
    expect((await store.load()).byId.get("Q-auth-library")!.answer!.selected).toEqual(["b"]);
    await expect(store.answer(["Q-"], { selected: ["a"] }, "c")).rejects.toMatchObject({ code: "ambiguous_id" });
    await expect(store.answer(["nope"], {}, "c")).rejects.toMatchObject({ code: "not_found" });
  });

  it("delete / restore", async () => {
    const [q] = await store.create(auth, "c");
    await store.remove([q!.id], "c");
    const s = await store.load();
    expect(filterQuestions(s.questions)).toHaveLength(0);
    expect(filterQuestions(s.questions, { onlyDeleted: true })).toHaveLength(1);
    await expect(store.answer([q!.id], { selected: ["a"] }, "c")).rejects.toThrow(/restore/);
    await store.restore([q!.id], "c");
    expect(filterQuestions((await store.load()).questions)).toHaveLength(1);
  });

  it("bulk operations are all-or-nothing and tolerate duplicate ids", async () => {
    const qs = await store.create([{ title: "1" }, { title: "2" }], "c");
    const ids = qs.map((q) => q.id);
    await store.setStatus([ids[0]!, ids[0]!], "later", "c");
    await expect(store.setStatus(ids, "later", "c")).rejects.toThrow(/only open/); // first is already later
    expect((await store.load()).byId.get(ids[1]!)!.status).toBe("open"); // nothing written
  });

  it("filters combine", async () => {
    await store.create([{ title: "Cache layer", categories: ["infra"], source: "src/cache.ts" }, { title: "Button color", categories: ["ux"] }], "c");
    const { questions } = await store.load();
    expect(filterQuestions(questions, { category: ["infra"] })).toHaveLength(1);
    expect(filterQuestions(questions, { category: ["infra"], text: "button" })).toHaveLength(0);
    expect(filterQuestions(questions, { source: "CACHE" })).toHaveLength(1);
    expect(filterQuestions(questions, { status: ["answered"] })).toHaveLength(0);
  });
});

describe("replay", () => {
  it("orders by timestamp so a union merge that interleaves lines still works", () => {
    const e = (op: string, at: string, data?: object) => JSON.stringify({ v: 1, op, id: "Q-x", at, by: "t", data });
    const text = [
      e("answer", "2026-01-01T00:00:02.000Z", { selected: ["a"] }),
      e("create", "2026-01-01T00:00:01.000Z", { title: "t", suggestions: [{ key: "a", label: "A" }] }),
    ].join("\n") + "\n";
    expect(replay(parseLog(text)).questions[0]).toMatchObject({ status: "answered" });
  });

  it("reports the line number of a broken line", () => {
    const good = JSON.stringify({ v: 1, op: "delete", id: "x", at: "2026-01-01T00:00:00.000Z", by: "t" });
    expect(() => parseLog(`${good}\n${good}\n{oops\n${good}\n`)).toThrow(/data\.jsonl:3: invalid JSON/);
    expect(() => parseLog(`${good}\n{"v":1,"op":"zzz","id":"x","at":"2026-01-01T00:00:00Z","by":"t"}\n`)).toThrow(/data\.jsonl:2: invalid event \(unknown op/);
  });

  it("gives a specific message for a truncated last line", () => {
    const good = JSON.stringify({ v: 1, op: "delete", id: "x", at: "2026-01-01T00:00:00.000Z", by: "t" });
    const err = (() => { try { parseLog(`${good}\n{"v":1,"op":"cre`); } catch (e) { return e as AskpadError; } })();
    expect(err?.code).toBe("truncated_log");
    expect(err?.message).toMatch(/data\.jsonl:2: last line is incomplete/);
  });

  it("surfaces corruption when reading and refuses to write over it", async () => {
    await store.create({ title: "ok" }, "c");
    await appendFile(store.dataPath, "garbage\n");
    await expect(store.load()).rejects.toThrow(/data\.jsonl:2/);
    await expect(store.create({ title: "more" }, "c")).rejects.toThrow(/data\.jsonl:2/);
  });

  it("appends safely after a file that lacks a final newline", async () => {
    await store.create({ title: "one" }, "c");
    const text = (await readFile(store.dataPath, "utf8")).trimEnd();
    await writeFile(store.dataPath, text); // valid line, no newline
    await store.create({ title: "two" }, "c");
    expect((await store.load()).questions).toHaveLength(2);
  });
});

describe("locking", () => {
  let build: string;
  beforeAll(async () => {
    build = await mkdtemp(join(tmpdir(), "askpad-build-"));
    execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", build], { stdio: "inherit" });
  }, 60_000);

  it("serializes in-process concurrent writers without losing events", async () => {
    await Promise.all(Array.from({ length: 40 }, (_, i) => store.create({ title: `q${i}` }, "c")));
    const { questions } = await store.load();
    expect(questions).toHaveLength(40);
    expect(new Set(questions.map((q) => q.id)).size).toBe(40);
  });

  it("serializes writers across processes", async () => {
    const script = `
      import { Store } from ${JSON.stringify(pathToFileURL(join(build, "core/index.js")).href)};
      const s = new Store(process.argv[1]);
      for (let i = 0; i < 15; i++) await s.create({ title: process.argv[2] + i }, "p");
    `;
    const run = (tag: string) =>
      new Promise<void>((res, rej) => {
        const p = spawn(process.execPath, ["--input-type=module", "-e", script, store.dir, tag], { stdio: ["ignore", "inherit", "inherit"] });
        p.on("exit", (c) => (c === 0 ? res() : rej(new Error(`child exited ${c}`))));
      });
    await Promise.all(["a", "b", "c", "d"].map(run));
    const { questions } = await store.load();
    expect(questions).toHaveLength(60);
    expect(new Set(questions.map((q) => q.id)).size).toBe(60);
  }, 60_000);

  it("breaks a stale lock", async () => {
    await writeFile(store.lockPath, "{}");
    const old = new Date(Date.now() - 60_000);
    const { utimes } = await import("node:fs/promises");
    await utimes(store.lockPath, old, old);
    await store.create({ title: "after stale" }, "c");
    expect((await store.load()).questions).toHaveLength(1);
  });

  it("times out when a fresh lock is held", async () => {
    await writeFile(store.lockPath, "{}");
    await expect(withLock(store.lockPath, async () => 1, { timeoutMs: 100 })).rejects.toMatchObject({ code: "lock_timeout" });
  });
});

describe("git worktrees", () => {
  it("uses the main tree's .askpad unless --local or useMainTree=false", async () => {
    const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "ignore" });
    git(root, "init", "-q", "-b", "main");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");
    const wt = join(await mkdtemp(join(tmpdir(), "askpad-wt-")), "wt");
    git(root, "worktree", "add", "-q", wt, "-b", "feature");
    expect(findAskpadDir(wt)).toBe(join(root, DIR_NAME));
    expect(findAskpadDir(wt, { local: true })).toBe(join(wt, DIR_NAME));
    const cfg = join(wt, DIR_NAME, "config.json");
    await writeFile(cfg, (await readFile(cfg, "utf8")).replace('"useMainTree": true', '"useMainTree": false'));
    expect(findAskpadDir(wt)).toBe(join(wt, DIR_NAME));
  });
});
