import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store, initStore } from "../src/core/index.js";
import { main } from "../src/cli/main.js";
import { startServer, type RunningServer } from "../src/server/index.js";

let root: string, store: Store, server: RunningServer, uiDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "askpad-srv-"));
  store = new Store(await initStore(root));
  uiDir = join(root, "ui");
  await mkdir(join(uiDir, "assets"), { recursive: true });
  await writeFile(join(uiDir, "index.html"), "<!doctype html><title>UI</title>");
  await writeFile(join(uiDir, "assets/app.js"), "console.log(1)");
  await writeFile(join(root, "secret.txt"), "secret");
  server = await startServer({ dir: store.dir, port: 0, uiDir, by: "web", pollMs: 100 });
});
afterEach(async () => {
  await server.close();
});

interface Res { status: number; body: any; text: string; headers: http.IncomingHttpHeaders }
function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string>; port?: number } = {}): Promise<Res> {
  const port = opts.port ?? server.port;
  const hasBody = opts.body !== undefined;
  const headers: Record<string, string> = { Host: `127.0.0.1:${port}`, ...opts.headers };
  if (method !== "GET" && !("Origin" in headers) && opts.headers?.Origin !== "") headers.Origin = `http://127.0.0.1:${port}`;
  if (hasBody && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  if (!hasBody && method !== "GET" && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let body: any;
        try { body = JSON.parse(text); } catch { /* html etc */ }
        resolve({ status: res.statusCode!, body, text, headers: res.headers });
      });
    });
    req.on("error", reject);
    if (hasBody) req.write(typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body));
    req.end();
  });
}

const mk = async (n = 1) => store.create(Array.from({ length: n }, (_, i) => ({ title: `Q${i}`, suggestions: [{ label: "x" }, { label: "y" }], recommended: { key: "b" } })), "t");

describe("api", () => {
  it("serves state", async () => {
    const [q] = await mk();
    const r = await call("GET", "/api/state");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ prefix: "Q", by: "web", categories: [] });
    expect(r.body.project).toMatch(/askpad-srv-/);
    expect(r.body.questions[0].id).toBe(q!.id);
  });

  it("creates, patches and answers questions, attributed to the UI user", async () => {
    const c = await call("POST", "/api/questions", { body: { title: "New", suggestions: [{ label: "x" }], categories: ["ux"] } });
    expect(c.status).toBe(200);
    const id = c.body.questions[0].id;
    expect(c.body.questions[0].createdBy).toBe("web");
    const p = await call("PATCH", `/api/questions/${id}`, { body: { title: "Renamed", addCategories: ["infra"] } });
    expect(p.body.questions[0]).toMatchObject({ title: "Renamed", categories: ["ux", "infra"] });
    const a = await call("POST", `/api/questions/${id}/answer`, { body: { selected: ["a"], note: "n" } });
    expect(a.body.questions[0]).toMatchObject({ status: "answered", answer: { selected: ["a"], note: "n" } });
    expect((await call("GET", "/api/state")).body.categories).toEqual(["ux", "infra"]);
  });

  it("maps errors to JSON with sensible status codes", async () => {
    const [q] = await mk();
    expect((await call("POST", `/api/questions/${q!.id}/answer`, { body: { selected: ["zz"] } })).status).toBe(400);
    expect((await call("PATCH", "/api/questions/nope", { body: { title: "x" } })).status).toBe(404);
    const conflict = await call("POST", "/api/bulk", { body: { action: "status", status: "applied", ids: [q!.id] } });
    expect(conflict.status).toBe(200); // lenient: skipped, not failed
    expect(conflict.body.skipped[0].id).toBe(q!.id);
    expect((await call("POST", "/api/questions", { body: "{bad" })).body.error.message).toMatch(/Invalid JSON/);
    expect((await call("GET", "/api/nope")).status).toBe(404);
  });

  it("bulk actions skip what does not apply instead of failing the batch", async () => {
    const qs = await mk(3);
    const ids = qs.map((q) => q.id);
    await store.answer([ids[0]!], { selected: ["a"] }, "t");
    let r = await call("POST", "/api/bulk", { body: { action: "status", status: "later", ids } });
    expect(r.body.questions.map((q: any) => q.id)).toEqual([ids[1], ids[2]]);
    expect(r.body.skipped).toHaveLength(1);
    r = await call("POST", "/api/bulk", { body: { action: "add-category", category: "ux", ids } });
    expect(r.body.questions.every((q: any) => q.categories.includes("ux"))).toBe(true);
    r = await call("POST", "/api/bulk", { body: { action: "remove-category", category: "ux", ids: [ids[0]] } });
    expect(r.body.questions[0].categories).toEqual([]);
    r = await call("POST", "/api/bulk", { body: { action: "accept-recommended", ids } });
    expect(r.body.questions).toHaveLength(3);
    expect(r.body.skipped).toEqual([]);
    r = await call("POST", "/api/bulk", { body: { action: "delete", ids: [ids[0], ids[1]] } });
    expect(r.body.questions).toHaveLength(2);
    r = await call("POST", "/api/bulk", { body: { action: "delete", ids: [ids[0], ids[2]] } });
    expect(r.body.skipped.map((s: any) => s.id)).toEqual([ids[0]]);
    r = await call("POST", "/api/bulk", { body: { action: "restore", ids: [ids[0], ids[1]] } });
    expect(r.body.questions).toHaveLength(2);
    expect((await call("POST", "/api/bulk", { body: { action: "nope", ids: [ids[0]] } })).status).toBe(400);
    expect((await call("POST", "/api/bulk", { body: { action: "delete", ids: [] } })).status).toBe(400);
  });

  it("revert undoes answers and statuses with ordinary events", async () => {
    const qs = await mk(2);
    const [a, b] = qs.map((q) => q.id) as [string, string];
    await store.setStatus([b], "later", "t");
    const before = (await call("GET", "/api/state")).body.questions.map((q: any) => ({ id: q.id, status: q.status, answer: q.answer ?? null }));
    await call("POST", "/api/bulk", { body: { action: "accept-recommended", ids: [a, b] } });
    expect((await store.load()).byId.get(b)!.status).toBe("answered");
    const r = await call("POST", "/api/revert", { body: { snapshots: before } });
    expect(r.status).toBe(200);
    const state = await store.load();
    expect(state.byId.get(a)).toMatchObject({ status: "open" });
    expect(state.byId.get(a)!.answer).toBeUndefined();
    expect(state.byId.get(b)!.status).toBe("later");
    expect((await call("POST", "/api/revert", { body: { snapshots: [{ id: a, status: "bogus", answer: null }] } })).status).toBe(400);
  });
});

describe("security", () => {
  it("rejects unexpected Host headers (DNS rebinding) on every route", async () => {
    for (const path of ["/api/state", "/", "/api/events"]) {
      const r = await call("GET", path, { headers: { Host: "evil.example.com" } });
      expect(r.status, path).toBe(403);
      expect(r.body.error.message).toMatch(/--allow-host evil\.example\.com/);
    }
    expect((await call("GET", "/api/state", { headers: { Host: `localhost:${server.port}` } })).status).toBe(200);
  });

  it("requires a matching Origin and JSON content type for writes", async () => {
    const body = { title: "x" };
    expect((await call("POST", "/api/questions", { body, headers: { Origin: "http://evil.example.com" } })).status).toBe(403);
    expect((await call("POST", "/api/questions", { body, headers: { Origin: "" } })).status).toBe(403);
    expect((await call("POST", "/api/questions", { body, headers: { "Content-Type": "text/plain" } })).status).toBe(400);
    expect((await store.load()).questions).toHaveLength(0);
    expect((await call("POST", "/api/questions", { body })).status).toBe(200);
  });

  it("allows extra hosts via option, and Origin must then match that host", async () => {
    const s2 = await startServer({ dir: store.dir, port: 0, uiDir, allowedHosts: ["Box.tailnet.ts.net"], host: "127.0.0.1" });
    try {
      const h = "box.tailnet.ts.net:4317";
      expect((await call("GET", "/api/state", { port: s2.port, headers: { Host: h } })).status).toBe(200);
      expect((await call("POST", "/api/questions", { port: s2.port, body: { title: "t" }, headers: { Host: h, Origin: `http://${h}` } })).status).toBe(200);
      expect((await call("POST", "/api/questions", { port: s2.port, body: { title: "t" }, headers: { Host: h, Origin: "http://127.0.0.1:1" } })).status).toBe(403);
    } finally {
      await s2.close();
    }
  });

  it("serves only files inside the UI folder", async () => {
    expect((await call("GET", "/")).text).toContain("<title>UI</title>");
    expect((await call("GET", "/assets/app.js")).headers["content-type"]).toMatch(/javascript/);
    expect((await call("GET", "/some/route")).text).toContain("<title>UI</title>"); // SPA fallback
    expect((await call("GET", "/missing.js")).status).toBe(404);
    for (const p of ["/../secret.txt", "/..%2Fsecret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"]) {
      const r = await call("GET", p);
      expect(r.text, p).not.toContain("secret");
    }
  });
});

describe("live updates", () => {
  function listen(): Promise<{ events: Array<{ event: string; data: any }>; close: () => void; next: (name: string, n?: number) => Promise<void> }> {
    return new Promise((resolve) => {
      const events: Array<{ event: string; data: any }> = [];
      const waiters: Array<() => void> = [];
      const req = http.get({ host: "127.0.0.1", port: server.port, path: "/api/events", headers: { Host: `127.0.0.1:${server.port}` } }, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (d: string) => {
          buf += d;
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.+)$/m.exec(chunk)?.[1];
            const data = /^data: (.+)$/m.exec(chunk)?.[1];
            if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
            waiters.splice(0).forEach((w) => w());
          }
        });
        const next = (name: string, n = 1) =>
          new Promise<void>((ok, bad) => {
            const t = setTimeout(() => bad(new Error(`timed out waiting for ${name}`)), 5000);
            const check = () => {
              if (events.filter((e) => e.event === name).length >= n) { clearTimeout(t); ok(); } else waiters.push(check);
            };
            check();
          });
        resolve({ events, close: () => req.destroy(), next });
      });
    });
  }

  it("pushes a change event when the CLI/other process writes", async () => {
    const l = await listen();
    await l.next("hello");
    await store.create({ title: "from cli" }, "cli");
    await l.next("change");
    const v = (await call("GET", "/api/state")).body.version;
    expect(l.events.at(-1)!.data.version).toBe(v);
    await main(["add", "via cli code path"], { cwd: root, readStdin: async () => "", out: () => {}, err: () => {} });
    await l.next("change", 2);
    l.close();
  });

  it("also pushes for the server's own writes and for config changes", async () => {
    const l = await listen();
    await l.next("hello");
    await call("POST", "/api/questions", { body: { title: "x" } });
    await l.next("change");
    await store.addCategory("docs");
    await l.next("change", 2);
    l.close();
  });
});

describe("askpad ui command", () => {
  it("starts the server and prints the url; a second start says it is already running", async () => {
    let out = "", err = "", handle: RunningServer | undefined;
    const io = { cwd: root, readStdin: async () => "", out: (s: string) => (out += s), err: (s: string) => (err += s), onServer: (s: RunningServer) => (handle = s) };
    expect(await main(["ui", "--port", "0"], io)).toBe(0);
    try {
      expect(JSON.parse(out).url).toBe(handle!.url);
      expect((await call("GET", "/api/state", { port: handle!.port })).status).toBe(200);
      let out2 = "";
      const second = { ...io, out: (s: string) => (out2 += s), onServer: () => expect.unreachable("a second server started") };
      expect(await main(["ui", "--port", String(handle!.port)], second)).toBe(0);
      expect(JSON.parse(out2)).toMatchObject({ ok: true, alreadyRunning: true, url: handle!.url });
      // Binding all interfaces over a loopback server is the same situation.
      out2 = "";
      expect(await main(["ui", "--port", String(handle!.port), "--host", "0.0.0.0", "--pretty"], second)).toBe(0);
      expect(out2).toMatch(/already running at http:\/\/localhost:/);
      expect(await main(["ui", "--port", "abc"], { ...io, err: () => {} })).toBe(2);
    } finally {
      await handle!.close();
    }
    expect(err).toBe("");
  });

  const startAt = async (port: number) => {
    let err = "";
    const code = await main(["ui", "--port", String(port)], { cwd: root, readStdin: async () => "", out: () => {}, err: (s) => (err += s) });
    return { code, message: JSON.parse(err).error.message as string };
  };

  it("fails when the port belongs to another project's server", async () => {
    const other = await mkdtemp(join(tmpdir(), "askpad-other-"));
    const running = await startServer({ dir: await initStore(other), port: 0, uiDir });
    try {
      const r = await startAt(running.port);
      expect(r.code).toBe(1);
      expect(r.message).toMatch(/already in use .* by Askpad for another project/);
    } finally {
      await running.close();
    }
  });

  it("fails when the port belongs to something else", async () => {
    const stranger = http.createServer((_req, res) => res.end("hello"));
    await new Promise<void>((r) => stranger.listen(0, "127.0.0.1", r));
    try {
      const r = await startAt((stranger.address() as AddressInfo).port);
      expect(r.code).toBe(1);
      expect(r.message).toMatch(/already in use/);
      expect(r.message).not.toMatch(/Askpad for/);
    } finally {
      stranger.close();
    }
  });
});
