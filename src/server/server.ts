import { createHash } from "node:crypto";
import { createServer, get, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, realpathSync, watch, statSync, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { AskpadError, Store, resolveActor, type Question, type Skipped, type UpdateFields } from "../core/index.js";

export interface ServerOptions {
  /** The .askpad directory. */
  dir: string;
  host?: string;
  port?: number;
  /** Extra Host header names to accept (besides localhost and the bind address). */
  allowedHosts?: string[];
  /** Folder with the built UI. Defaults to dist/ui next to this module. */
  uiDir?: string;
  /** Name recorded as the author of changes made in the UI. */
  by?: string;
  /** Fallback polling interval for change detection, in ms. */
  pollMs?: number;
}

export interface RunningServer {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

/** The port is taken by an Askpad server for this same project. */
export class AlreadyRunningError extends AskpadError {
  constructor(readonly url: string) {
    super("conflict", `Askpad UI is already running at ${url}`);
  }
}

const MAX_BODY = 1_000_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const store = new Store(opts.dir);
  const config = await store.readConfig();
  const host = opts.host ?? config.ui.host;
  const wantPort = opts.port ?? config.ui.port;
  const allowed = new Set<string>(LOOPBACK);
  for (const h of [...config.ui.allowedHosts, ...(opts.allowedHosts ?? [])]) allowed.add(h.toLowerCase());
  if (host && host !== "0.0.0.0" && host !== "::") allowed.add(host.replace(/^\[|\]$/g, "").toLowerCase());
  const root = dirname(opts.dir);
  const by = opts.by ?? config.ui.by ?? resolveActor(undefined, root);
  const project = basename(root);
  const uiDir = opts.uiDir ?? join(dirname(fileURLToPath(import.meta.url)), "..", "ui");

  // ---- change detection (fs.watch on the folder + stat polling as a fallback) ----
  const clients = new Set<ServerResponse>();
  let lastVersion = version(opts.dir);
  const check = () => {
    const v = version(opts.dir);
    if (v === lastVersion) return;
    lastVersion = v;
    for (const res of clients) send(res, "change", { version: v });
  };
  let timer: NodeJS.Timeout | undefined;
  const onFsEvent = (_e: string, name: string | Buffer | null) => {
    const n = name?.toString();
    if (n && n !== "data.jsonl" && n !== "config.json") return;
    clearTimeout(timer);
    timer = setTimeout(check, 40);
  };
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(opts.dir, onFsEvent);
    watcher.on("error", () => {});
  } catch {
    /* polling covers it */
  }
  const poll = setInterval(check, opts.pollMs ?? 1500);
  const heartbeat = setInterval(() => {
    for (const res of clients) res.write(": ping\n\n");
  }, 25_000);

  const stopWatching = () => {
    clearInterval(poll);
    clearInterval(heartbeat);
    clearTimeout(timer);
    watcher?.close();
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e) => fail(res, e));
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // DNS-rebinding guard: only answer for names we expect.
    const hostHeader = (req.headers.host ?? "").toLowerCase();
    if (!allowed.has(hostName(hostHeader))) {
      throw new AskpadError("forbidden", `Host ${JSON.stringify(req.headers.host ?? "")} is not allowed. Start with: askpad ui --allow-host ${hostName(hostHeader) || "<name>"}`);
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const write = method !== "GET" && method !== "HEAD";
    if (write) {
      const origin = req.headers.origin;
      if (!origin || safeHost(origin) !== hostHeader) {
        throw new AskpadError("forbidden", "Cross-origin write refused: the Origin header must match the Host header.");
      }
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        throw new AskpadError("invalid", "Content-Type must be application/json.");
      }
    }

    const path = url.pathname;
    if (path.startsWith("/api/")) return api(req, res, method, path);
    if (write) throw new AskpadError("not_found", "Not found.");
    return serveStatic(res, path);
  }

  async function api(req: IncomingMessage, res: ServerResponse, method: string, path: string): Promise<void> {
    if (method === "GET" && path === "/api/ping") return json(res, 200, { app: "askpad", project: projectId(opts.dir) });
    if (method === "GET" && path === "/api/state") return json(res, 200, await snapshot());
    if (method === "GET" && path === "/api/events") return sse(req, res);

    if (method === "POST" && path === "/api/questions") {
      const body = await readJson(req);
      const items = Array.isArray(body) ? body : [body];
      return json(res, 200, { questions: await store.create(items as never, by) });
    }

    const m = /^\/api\/questions\/([^/]+)(\/answer)?$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]!);
      if (method === "PATCH" && !m[2]) {
        return json(res, 200, { questions: await store.update([id], (await readJson(req)) as UpdateFields, by) });
      }
      if (method === "POST" && m[2]) {
        const b = (await readJson(req)) as { selected?: string[]; other?: string | null; note?: string | null };
        return json(res, 200, { questions: await store.answer([id], b, by) });
      }
    }

    if (method === "POST" && path === "/api/bulk") return bulk((await readJson(req)) as BulkBody, res);
    if (method === "POST" && path === "/api/revert") {
      const b = (await readJson(req)) as { snapshots?: never[] };
      return json(res, 200, { questions: await store.revertTo(b.snapshots ?? [], by) });
    }
    throw new AskpadError("not_found", "Not found.");
  }

  interface BulkBody {
    action?: string;
    ids?: string[];
    status?: string;
    category?: string;
  }

  async function bulk(b: BulkBody, res: ServerResponse): Promise<void> {
    const ids = b.ids ?? [];
    if (!Array.isArray(ids) || !ids.length) throw new AskpadError("invalid", "ids must be a non-empty array.");
    const skipped: Skipped[] = [];
    let questions: Question[];
    switch (b.action) {
      case "delete":
        questions = await store.remove(ids, by, skipped);
        break;
      case "restore":
        questions = await store.restore(ids, by, skipped);
        break;
      case "status":
        if (b.status !== "open" && b.status !== "later" && b.status !== "applied") {
          throw new AskpadError("invalid", `status must be "open", "later" or "applied".`);
        }
        questions = await store.setStatus(ids, b.status, by, skipped);
        break;
      case "add-category":
      case "remove-category": {
        if (!b.category) throw new AskpadError("invalid", "category is required.");
        questions = await store.update(ids, b.action === "add-category" ? { addCategories: [b.category] } : { removeCategories: [b.category] }, by);
        break;
      }
      case "accept-recommended":
        questions = await store.acceptRecommended(ids, by, skipped);
        break;
      default:
        throw new AskpadError("invalid", `Unknown bulk action ${JSON.stringify(b.action)}.`);
    }
    json(res, 200, { questions, skipped });
  }

  async function snapshot() {
    const [state, cfg] = await Promise.all([store.load(), store.readConfig()]);
    return {
      project,
      by,
      version: version(opts.dir),
      prefix: cfg.prefix,
      categories: cfg.categories,
      questions: state.questions,
      warnings: state.warnings,
    };
  }

  function sse(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 2000\n\n");
    send(res, "hello", { version: version(opts.dir) });
    clients.add(res);
    req.on("close", () => clients.delete(res));
  }

  async function serveStatic(res: ServerResponse, path: string): Promise<void> {
    let rel = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, "");
    if (rel === "" || rel.endsWith(sep)) rel += "index.html";
    if (rel.split(/[/\\]/).includes("..")) throw new AskpadError("not_found", "Not found.");
    let file = join(uiDir, rel);
    if (!existsSync(file) || !statSync(file).isFile()) {
      // Single-page app: unknown paths without an extension get the index page.
      if (extname(rel)) throw new AskpadError("not_found", "Not found.");
      file = join(uiDir, "index.html");
    }
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(PLACEHOLDER(project));
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      "Cache-Control": file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(wantPort, host, resolve);
    });
  } catch (e) {
    stopWatching();
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    const holder = await ping(host, wantPort);
    if (holder === projectId(opts.dir)) throw new AlreadyRunningError(urlFor(host, wantPort));
    const who = holder ? " by Askpad for another project" : "";
    throw new AskpadError("conflict", `Port ${wantPort} is already in use on ${host}${who}. Try --port <other>, or set ui.port in .askpad/config.json.`);
  }
  const port = (server.address() as AddressInfo).port;

  return {
    url: urlFor(host, port),
    host,
    port,
    async close() {
      stopWatching();
      for (const res of clients) res.end();
      clients.clear();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

// ---- helpers ------------------------------------------------------------------

function version(dir: string): string {
  const part = (f: string) => {
    try {
      const s = statSync(join(dir, f));
      return `${s.size}-${Math.floor(s.mtimeMs)}`;
    } catch {
      return "0";
    }
  };
  return `${part("data.jsonl")}.${part("config.json")}`;
}

function urlFor(host: string, port: number): string {
  const shown = host === "0.0.0.0" || host === "::" ? "localhost" : host.includes(":") ? `[${host}]` : host;
  return `http://${shown}:${port}/`;
}

/** Tells two projects' servers apart without revealing the path. */
function projectId(dir: string): string {
  return createHash("sha256").update(realpathSync(dir)).digest("hex").slice(0, 16);
}

/** The project id of the Askpad server on this port, or null if there is none. */
function ping(host: string, port: number): Promise<string | null> {
  const target = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host.replace(/^\[|\]$/g, "");
  return new Promise((resolve) => {
    const req = get({ host: target, port, path: "/api/ping", timeout: 2000 }, (res) => {
      let text = "";
      res.on("data", (d) => {
        text += d;
        if (text.length > 1000) req.destroy();
      });
      res.on("end", () => {
        try {
          const body = JSON.parse(text) as { app?: unknown; project?: unknown };
          resolve(body.app === "askpad" && typeof body.project === "string" ? body.project : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.on("close", () => setImmediate(resolve, null));
  });
}

/** "Host" header value -> lowercase hostname without port. */
function hostName(h: string): string {
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end < 0 ? h : h.slice(0, end + 1);
  }
  return h.replace(/:\d+$/, "");
}

/** "http://host:port" -> "host:port" (lowercase), or null if unparsable. */
function safeHost(origin: string): string | null {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new AskpadError("invalid", "Request body too large.");
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (e) {
    throw new AskpadError("invalid", `Invalid JSON body (${(e as Error).message}).`);
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function send(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const STATUS_FOR: Record<string, number> = {
  not_found: 404,
  invalid: 400,
  usage: 400,
  ambiguous_id: 400,
  conflict: 409,
  forbidden: 403,
  lock_timeout: 503,
};

function fail(res: ServerResponse, e: unknown): void {
  const err = e instanceof AskpadError ? e : new AskpadError("invalid", (e as Error).message ?? String(e));
  const status = e instanceof AskpadError ? (STATUS_FOR[err.code] ?? 500) : 500;
  if (res.headersSent) return void res.end();
  json(res, status, { error: { code: e instanceof AskpadError ? err.code : "internal", message: err.message } });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

const PLACEHOLDER = (project: string) =>
  `<!doctype html><meta charset="utf-8"><title>Askpad</title><body style="font:16px system-ui;margin:2rem"><h1>Askpad · ${project.replace(/[<&]/g, "")}</h1><p>The web UI has not been built yet. The API is running: <a href="/api/state">/api/state</a>.</p>`;
