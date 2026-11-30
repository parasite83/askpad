import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.js";
import { parseLog, replay } from "../src/core/index.js";
import { startServer } from "../src/server/index.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "askpad-clash-"));
});

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
async function run(args: string[], stdin = "") {
  let out = "", err = "";
  const code = await main(args, { cwd: root, readStdin: async () => stdin, out: (s) => (out += s), err: (s) => (err += s) });
  expect(code, err).toBe(0);
  return { out, json: args.includes("--pretty") ? undefined : JSON.parse(out) };
}
const add = (id: string, title: string, by: string) => run(["add", "--json", "-", "--by", by], JSON.stringify({ id, title, suggestions: [{ label: "x" }] }));

const log = (...events: Array<[op: string, id: string, minute: number, data?: object]>) =>
  events.map(([op, id, minute, data]) => JSON.stringify({ v: 1, op, id, at: `2026-01-01T00:0${minute}:00.000Z`, by: "t", data })).join("\n") + "\n";
const read = (text: string) => replay(parseLog(text));

describe("duplicate ids across branches", () => {
  it("are reported after a real merge, and the report is enough to fix them", async () => {
    git("init", "-q", "-b", "main");
    await run(["init"]);
    git("add", "-A");
    git("commit", "-qm", "init");
    git("checkout", "-qb", "other");
    await add("auth", "Which SSO provider?", "bob");
    await run(["answer", "Q-auth", "--pick", "a", "--by", "bob"]);
    git("commit", "-qam", "bob");
    git("checkout", "-q", "main");
    await new Promise((r) => setTimeout(r, 5));
    await add("auth", "Which auth library?", "ann"); // later than bob's, so bob's keeps the id
    git("commit", "-qam", "ann");
    git("merge", "-q", "--no-edit", "other");

    const listed = (await run(["list"])).json;
    expect(listed.questions.map((q: any) => q.title)).toEqual(["Which SSO provider?"]);
    expect(listed.warnings).toHaveLength(1);
    const [w] = listed.warnings;
    expect(w).toMatchObject({ code: "duplicate_id", id: "Q-auth", kept: { title: "Which SSO provider?", by: "bob" }, ignored: { op: "create", title: "Which auth library?", by: "ann" } });
    const path = join(root, ".askpad/data.jsonl");
    const lines = (await readFile(path, "utf8")).split("\n");
    expect(JSON.parse(lines[w.kept.line - 1]!).by).toBe("bob");
    expect(JSON.parse(lines[w.ignored.line - 1]!).by).toBe("ann");
    expect(w.otherLines.map((n: number) => JSON.parse(lines[n - 1]!).op)).toEqual(["answer"]);
    expect(w.message).toContain(`put an unused id in the "id" on line ${w.ignored.line}`);

    // Writes report it too, and --pretty prints it.
    expect((await run(["add", "Unrelated"])).json.warnings).toHaveLength(1);
    expect((await run(["list", "--pretty"])).out).toContain(`Warning: ${w.message.split(".")[0]}`);

    const now = (await readFile(path, "utf8")).split("\n");
    now[w.ignored.line - 1] = now[w.ignored.line - 1]!.replace('"Q-auth"', '"Q-auth-library"');
    await writeFile(path, now.join("\n"));
    const fixed = (await run(["list"])).json;
    expect(fixed).not.toHaveProperty("warnings");
    expect(fixed.count).toBe(3);
  });

  it("are served to the web page", async () => {
    await run(["init"]);
    await writeFile(join(root, ".askpad/data.jsonl"), log(["create", "Q-x", 1, { title: "A" }], ["create", "Q-x", 2, { title: "B" }]));
    const server = await startServer({ dir: join(root, ".askpad"), port: 0 });
    try {
      const state = (await (await fetch(`${server.url}api/state`)).json()) as { warnings: unknown[] };
      expect(state.warnings).toMatchObject([{ id: "Q-x", kept: { line: 1 }, ignored: { line: 2 } }]);
    } finally {
      await server.close();
    }
  });

  it("decides by time, not by line order, and keeps the original title", () => {
    const state = read(log(["create", "Q-x", 3, { title: "later" }], ["create", "Q-x", 1, { title: "earlier" }], ["update", "Q-x", 4, { title: "edited" }]));
    expect(state.warnings).toMatchObject([{ kept: { line: 2, title: "earlier" }, ignored: { line: 1, title: "later" }, otherLines: [3] }]);
  });

  it("covers a rename onto a taken id", () => {
    const state = read(log(["create", "Q-a", 1, { title: "A" }], ["create", "Q-b", 2, { title: "B" }], ["rename", "Q-a", 3, { to: "Q-x" }], ["rename", "Q-b", 4, { to: "Q-x" }]));
    expect(state.warnings).toMatchObject([{ id: "Q-x", kept: { line: 3, title: "A" }, ignored: { op: "rename", line: 4, title: "B" }, otherLines: [] }]);
    expect(state.warnings[0]!.message).toContain('"to" on line 4');
    expect(state.byId.get("Q-b")!.title).toBe("B");
  });

  it("covers a new question taking an id that is only an old alias", () => {
    const state = read(log(["create", "Q-x", 1, { title: "A" }], ["rename", "Q-x", 2, { to: "Q-y" }], ["create", "Q-x", 3, { title: "B" }]));
    expect(state.warnings).toMatchObject([{ id: "Q-x", kept: { line: 1 }, ignored: { line: 3 }, otherLines: [2] }]);
  });

  it("reports each hidden question once", () => {
    const b: [string, string, number, object] = ["create", "Q-x", 2, { title: "B" }];
    const state = read(log(["create", "Q-x", 1, { title: "A" }], b, b, ["create", "Q-x", 3, { title: "C" }]));
    expect(state.warnings.map((w) => w.ignored.title)).toEqual(["B", "C"]);
  });

  it("ignores repeated lines and both branches making the same rename", () => {
    const create: [string, string, number, object] = ["create", "Q-a", 1, { title: "A" }];
    const rename: [string, string, number, object] = ["rename", "Q-a", 2, { to: "Q-x" }];
    expect(read(log(create, create, rename, rename, create, ["rename", "Q-a", 3, { to: "Q-x" }])).warnings).toEqual([]);
  });
});
