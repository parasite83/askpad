import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "askpad-cli-"));
  process.env.ASKPAD_ACTOR = "tester";
});

interface Result { code: number; out: string; err: string; json: any }
async function run(args: string[], stdin = "", at = cwd): Promise<Result> {
  let out = "", err = "";
  const code = await main(args, { cwd: at, readStdin: async () => stdin, out: (s) => (out += s), err: (s) => (err += s) });
  let json: any;
  try { json = JSON.parse(out || err); } catch { /* not json */ }
  return { code, out, err, json };
}
const ok = async (args: string[], stdin?: string) => {
  const r = await run(args, stdin);
  expect(r.code, r.err).toBe(0);
  return r.json;
};
const ids = (j: any): string[] => j.questions.map((q: any) => q.id);

describe("cli", () => {
  beforeEach(async () => { await ok(["init"]); });

  it("prints the package version", async () => {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    const r = await run(["--version"]);
    expect(r).toMatchObject({ code: 0, out: `${pkg.version}\n` });
  });

  it("init is JSON and refuses to run twice", async () => {
    const r = await run(["init"]);
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe("already_initialized");
  });

  it("add with flags, then list/show", async () => {
    const j = await ok(["add", "Which auth library?", "--context", "SSO", "-c", "architecture", "-c", "ux", "--source", "a.md",
      "-s", "Lucia::lighter", "-s", "Auth.js", "--recommend", "a", "--reason", "simple"]);
    const q = j.questions[0];
    expect(q).toMatchObject({ title: "Which auth library?", status: "open", categories: ["architecture", "ux"], createdBy: "tester",
      suggestions: [{ key: "a", label: "Lucia", explanation: "lighter" }, { key: "b", label: "Auth.js" }], recommended: { key: "a", reason: "simple" } });
    const l = await ok(["list"]);
    expect(l.count).toBe(1);
    const s = await ok(["show", q.id.slice(0, 4), "--history"]);
    expect(s.questions[0].history[0]).toMatchObject({ op: "create", by: "tester" });
  });

  it("adds a batch from stdin and a file; batch is all-or-nothing", async () => {
    const j = await ok(["add", "--json", "-"], JSON.stringify([{ title: "A" }, { title: "B", categories: ["infra"], suggestions: [{ label: "x" }] }]));
    expect(j.questions).toHaveLength(2);
    const bad = await run(["add", "--json", "-"], JSON.stringify([{ title: "C" }, { title: "" }]));
    expect(bad.code).toBe(1);
    expect(bad.json.error.message).toMatch(/item 1/);
    expect((await ok(["list"])).count).toBe(2);
    const f = join(cwd, "q.json");
    await writeFile(f, JSON.stringify({ title: "single object" }));
    expect((await ok(["add", "--json", f])).questions).toHaveLength(1);
    expect((await run(["add", "--json", "-"], "{nope")).json.error.message).toMatch(/invalid JSON/);
  });

  it("batch items can choose readable ids", async () => {
    const j = await ok(["add", "--json", "-"], JSON.stringify([{ id: "auth-library", title: "A" }, { id: "Q-cache", title: "B" }, { title: "C" }]));
    expect(ids(j).slice(0, 2)).toEqual(["Q-auth-library", "Q-cache"]);
    expect(ids(j)[2]).toMatch(/^Q-[a-z2-7]{4}$/);
    expect((await ok(["show", "Q-auth-library"])).questions[0].title).toBe("A");
  });

  it("a duplicate or invalid id fails the whole batch", async () => {
    const add = (items: unknown[]) => run(["add", "--json", "-"], JSON.stringify(items));
    const first = (await ok(["add", "--json", "-"], JSON.stringify({ id: "taken", title: "T" }))).questions[0].id;
    await ok(["rename", first, "renamed"]);
    const gone = (await ok(["add", "--json", "-"], JSON.stringify({ id: "gone", title: "G" }))).questions[0].id;
    await ok(["delete", gone]);
    const cases: Array<[unknown[], RegExp]> = [
      [[{ title: "ok" }, { id: "x", title: "1" }, { id: "Q-x", title: "2" }], /item 2: Q-x is already in use/],
      [[{ title: "ok" }, { id: "renamed", title: "1" }], /item 1: Q-renamed is already in use/],
      [[{ title: "ok" }, { id: "taken", title: "old alias" }], /Q-taken is already in use/],
      [[{ title: "ok" }, { id: "gone", title: "deleted" }], /Q-gone is already in use/],
      [[{ title: "ok" }, { id: "has space", title: "1" }], /item 1: invalid id/],
      [[{ title: "ok" }, { id: 7, title: "1" }], /item 1: invalid id/],
    ];
    for (const [items, message] of cases) {
      const r = await add(items);
      expect(r.code).toBe(1);
      expect(r.json.error.message).toMatch(message);
    }
    expect((await ok(["list", "--all"])).count).toBe(1); // only Q-renamed; nothing from the failed batches
  });

  it("answer -> list answered -> apply flow, with bulk ids", async () => {
    const a = (await ok(["add", "One", "-s", "x", "-s", "y", "--recommend", "b"])).questions[0].id;
    const b = (await ok(["add", "Two", "-s", "x"])).questions[0].id;
    await ok(["answer", a, "--pick", "a", "--note", "n"]);
    expect(ids(await ok(["list", "--status", "answered"]))).toEqual([a]);
    expect((await ok(["list", "--status", "answered"])).questions[0].answer).toEqual({ selected: ["a"], other: null, note: "n" });
    await ok(["answer", b, "--other", "custom"]);
    expect((await ok(["list", "--status", "answered"])).count).toBe(2);
    const applied = await ok(["apply", a, b]);
    expect(applied.questions.map((q: any) => q.status)).toEqual(["applied", "applied"]);
    expect((await ok(["list"])).count).toBe(0); // applied hidden by default
    expect((await ok(["list", "--all"])).count).toBe(2);
    await ok(["reopen", a]);
    expect((await ok(["show", a])).questions[0]).toMatchObject({ status: "open", answer: { selected: ["a"] } });
  });

  it("answer --recommended, and failure when there is none", async () => {
    const a = (await ok(["add", "R", "-s", "x", "-s", "y", "--recommend", "b"])).questions[0].id;
    const b = (await ok(["add", "N", "-s", "x"])).questions[0].id;
    expect((await ok(["answer", a, "--recommended"])).questions[0].answer.selected).toEqual(["b"]);
    const r = await run(["answer", b, "--recommended"]);
    expect(r.code).toBe(1);
    expect(r.json.error.message).toMatch(/no recommended/);
  });

  it("filters, search, defer, delete, restore", async () => {
    const a = (await ok(["add", "Cache layer", "-c", "infra", "--source", "src/cache.ts"])).questions[0].id;
    const b = (await ok(["add", "Button color", "-c", "ux"])).questions[0].id;
    expect(ids(await ok(["list", "-c", "infra"]))).toEqual([a]);
    expect(ids(await ok(["list", "--source", "cache"]))).toEqual([a]);
    expect(ids(await ok(["search", "button"]))).toEqual([b]);
    expect((await ok(["list", "-c", "infra", "-q", "button"])).count).toBe(0);
    await ok(["defer", a]);
    expect(ids(await ok(["list", "--status", "later"]))).toEqual([a]);
    await ok(["delete", a, b]);
    expect((await ok(["list"])).count).toBe(0);
    expect((await ok(["list", "--deleted"])).count).toBe(2);
    await ok(["restore", a]);
    expect(ids(await ok(["list"]))).toEqual([a]);
  });

  it("update fields and categories; rename; category management", async () => {
    const a = (await ok(["add", "T", "-c", "ux", "--context", "old"])).questions[0].id;
    let q = (await ok(["update", a, "--title", "New", "--clear-context", "--add-category", "infra", "--remove-category", "ux"])).questions[0];
    expect(q).toMatchObject({ title: "New", categories: ["infra"] });
    expect(q.context).toBeUndefined();
    q = (await ok(["rename", a, "auth-library"])).questions[0];
    expect(q.id).toBe("Q-auth-library");
    expect(q.aliases).toEqual([a]);
    expect((await ok(["show", a])).questions[0].id).toBe("Q-auth-library");
    expect((await ok(["category", "rename", "infra", "platform"])).changed).toEqual(["Q-auth-library"]);
    expect((await ok(["show", "Q-auth"])).questions[0].categories).toEqual(["platform"]);
    const cfg = JSON.parse(await readFile(join(cwd, ".askpad/config.json"), "utf8"));
    expect(cfg.categories).toEqual(["ux", "platform"]); // 'ux' stays registered; 'infra' renamed
    expect((await ok(["category", "add", "docs"])).categories).toContain("docs");
    expect((await ok(["category", "remove", "platform"])).changed).toEqual(["Q-auth-library"]);
    expect((await run(["category", "add", "docs"])).json.error.code).toBe("conflict");
  });

  it("works from a subfolder", async () => {
    await ok(["add", "Q"]);
    const sub = join(cwd, "x/y");
    await mkdir(sub, { recursive: true });
    expect((await run(["list"], "", sub)).json.count).toBe(1);
  });

  it("--pretty gives text; errors are JSON on stderr, usage errors exit 2", async () => {
    await ok(["add", "Pretty one", "-c", "ux"]);
    const p = await run(["list", "--pretty"]);
    expect(p.out).toMatch(/○ Q-\w{4}\s+open\s+Pretty one\s+\[ux\]/);
    const nf = await run(["show", "nope"]);
    expect(nf.code).toBe(1);
    expect(nf.json.error).toMatchObject({ code: "not_found" });
    expect(nf.out).toBe("");
    for (const args of [["bogus"], ["list", "--nope"], ["answer"], ["answer", "x"], ["list", "--status", "weird"], ["add"]]) {
      const r = await run(args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.json.error.code).toBe("usage");
    }
  });

  it("reports a corrupt log with its line number", async () => {
    await ok(["add", "fine"]);
    const f = join(cwd, ".askpad/data.jsonl");
    await writeFile(f, (await readFile(f, "utf8")) + "broken\n");
    const r = await run(["list"]);
    expect(r.code).toBe(1);
    expect(r.json.error.message).toMatch(/data\.jsonl:2: invalid JSON/);
  });

  it("help is complete: every command has help; 'help agents' prints the guide", async () => {
    for (const c of ["init", "add", "list", "show", "search", "update", "answer", "defer", "apply", "reopen", "delete", "restore", "rename", "category", "ui"]) {
      const r = await run([c, "--help"]);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(new RegExp(`askpad ${c}`));
    }
    expect((await run(["help", "agents"])).out).toMatch(/askpad list --status answered/);
    expect((await run([])).out).toMatch(/Commands:/);
  });
});

describe("built binary", () => {
  it("runs end to end with exit codes", async () => {
    const out = await mkdtemp(join(tmpdir(), "askpad-bin-"));
    execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out], { stdio: "inherit" });
    const bin = join(out, "cli/index.js");
    const env = { ...process.env, ASKPAD_ACTOR: "bin" };
    const sh = (...a: string[]) => execFileSync(process.execPath, [bin, ...a], { cwd, env, encoding: "utf8" });
    sh("init");
    const added = JSON.parse(execFileSync(process.execPath, [bin, "add", "--json", "-"], { cwd, env, input: '[{"title":"via stdin"}]', encoding: "utf8" }));
    expect(added.questions[0].createdBy).toBe("bin");
    expect(JSON.parse(sh("list")).count).toBe(1);
    expect(() => execFileSync(process.execPath, [bin, "show", "zzz"], { cwd, env, stdio: "pipe" })).toThrow();
  }, 60_000);
});
