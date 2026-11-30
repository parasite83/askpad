import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import {
  AskpadError,
  Store,
  filterQuestions,
  findAskpadDir,
  fullId,
  initStore,
  resolveActor,
  resolveQuestion,
  type AskpadEvent,
  type Filter,
  type Question,
  type QuestionInput,
  type Status,
} from "../core/index.js";
import { AlreadyRunningError, startServer, type RunningServer } from "../server/index.js";
import { setupVscode, type SetupResult } from "../setup/vscode.js";
import { AGENT_GUIDE, COMMAND_HELP, MAIN_HELP } from "./help.js";
import { detail, line, setupReport } from "./pretty.js";

export interface IO {
  cwd: string;
  readStdin: () => Promise<string>;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Called with the running server by `askpad ui` (lets tests shut it down). */
  onServer?: (server: RunningServer) => void;
}

interface Output {
  json: unknown;
  pretty: string;
}

type Opts = NonNullable<ParseArgsConfig["options"]>;
type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

const GLOBAL_OPTS: Opts = {
  pretty: { type: "boolean" },
  by: { type: "string" },
  local: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};

const STATUSES: Status[] = ["open", "later", "answered", "applied"];

const FILTER_OPTS: Opts = {
  status: { type: "string", multiple: true },
  category: { type: "string", short: "c", multiple: true },
  source: { type: "string" },
  query: { type: "string", short: "q" },
  all: { type: "boolean" },
  deleted: { type: "boolean" },
};

const SUGGEST_OPT: Opts = { suggest: { type: "string", short: "s", multiple: true } };

const COMMANDS: Record<string, { opts: Opts; run: (c: Ctx) => Promise<Output> }> = {
  init: { opts: { prefix: { type: "string" }, vscode: { type: "boolean" }, "dry-run": { type: "boolean" } }, run: cmdInit },
  setup: { opts: { "dry-run": { type: "boolean" } }, run: cmdSetup },
  add: {
    opts: {
      context: { type: "string" },
      category: { type: "string", short: "c", multiple: true },
      source: { type: "string" },
      ...SUGGEST_OPT,
      recommend: { type: "string" },
      reason: { type: "string" },
      multi: { type: "boolean" },
      json: { type: "string" },
    },
    run: cmdAdd,
  },
  list: { opts: FILTER_OPTS, run: cmdList },
  search: { opts: FILTER_OPTS, run: cmdSearch },
  show: { opts: { history: { type: "boolean" } }, run: cmdShow },
  update: {
    opts: {
      title: { type: "string" },
      context: { type: "string" },
      source: { type: "string" },
      "clear-context": { type: "boolean" },
      "clear-source": { type: "boolean" },
      category: { type: "string", short: "c", multiple: true },
      "add-category": { type: "string", multiple: true },
      "remove-category": { type: "string", multiple: true },
      ...SUGGEST_OPT,
      recommend: { type: "string" },
      reason: { type: "string" },
      "clear-recommend": { type: "boolean" },
      multi: { type: "boolean" },
      single: { type: "boolean" },
    },
    run: cmdUpdate,
  },
  answer: {
    opts: {
      pick: { type: "string", multiple: true },
      other: { type: "string" },
      note: { type: "string" },
      recommended: { type: "boolean" },
    },
    run: cmdAnswer,
  },
  defer: { opts: {}, run: (c) => cmdStatus(c, "later") },
  apply: { opts: {}, run: (c) => cmdStatus(c, "applied") },
  reopen: { opts: {}, run: (c) => cmdStatus(c, "open") },
  delete: { opts: {}, run: (c) => cmdSimple(c, "remove") },
  restore: { opts: {}, run: (c) => cmdSimple(c, "restore") },
  rename: { opts: {}, run: cmdRename },
  category: { opts: {}, run: cmdCategory },
  ui: {
    opts: { host: { type: "string" }, port: { type: "string" }, "allow-host": { type: "string", multiple: true }, open: { type: "boolean" } },
    run: cmdUi,
  },
};

interface Ctx {
  io: IO;
  values: Values;
  args: string[];
  by: () => string;
  store: () => Store;
}

/** Run the CLI. Returns the process exit code. */
export async function main(argv: string[], io: IO): Promise<number> {
  let pretty = argv.includes("--pretty");
  try {
    const [name, ...rest] = argv;
    if (!name || name === "-h" || name === "--help") {
      io.out(MAIN_HELP + "\n");
      return 0;
    }
    if (name === "--version") {
      // package.json is two levels up from both src/cli and dist/cli.
      const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
      io.out(pkg.version + "\n");
      return 0;
    }
    if (name === "help") {
      const topic = rest.find((a) => !a.startsWith("-"));
      io.out(helpFor(topic) + "\n");
      return 0;
    }
    const cmd = COMMANDS[name];
    if (!cmd) throw usage(`Unknown command ${JSON.stringify(name)}. Run 'askpad --help'.`);

    let parsed;
    try {
      parsed = parseArgs({ args: rest, options: { ...GLOBAL_OPTS, ...cmd.opts }, allowPositionals: true, strict: true });
    } catch (e) {
      throw usage(`${(e as Error).message.split("\n")[0]} (see 'askpad ${name} --help')`);
    }
    const values = parsed.values as Values;
    pretty = Boolean(values.pretty);
    if (values.help) {
      io.out(helpFor(name) + "\n");
      return 0;
    }
    let store: Store | undefined;
    const ctx: Ctx = {
      io,
      values,
      args: parsed.positionals,
      by: () => resolveActor(str(values.by), io.cwd),
      store: () => (store ??= new Store(findAskpadDir(io.cwd, { local: Boolean(values.local) }))),
    };
    const out = await cmd.run(ctx);
    // Problems in the log go with the result of every command that read it.
    const warnings = store?.warnings ?? [];
    const text = pretty
      ? [out.pretty, ...warnings.map((w) => `Warning: ${w.message}`)].join("\n\n")
      : JSON.stringify(warnings.length ? { ...(out.json as object), warnings } : out.json, null, 2);
    io.out(text + "\n");
    return 0;
  } catch (e) {
    const err = e instanceof AskpadError ? e : new AskpadError("invalid", (e as Error).message ?? String(e));
    const unexpected = !(e instanceof AskpadError);
    if (pretty) io.err(`Error: ${err.message}\n`);
    else io.err(JSON.stringify({ error: { code: unexpected ? "internal" : err.code, message: err.message } }) + "\n");
    return err.code === "usage" ? 2 : 1;
  }
}

function helpFor(topic?: string): string {
  if (!topic) return MAIN_HELP;
  if (topic === "agents") return AGENT_GUIDE;
  return COMMAND_HELP[topic] ?? `No help for ${JSON.stringify(topic)}.\n\n${MAIN_HELP}`;
}

const usage = (m: string) => new AskpadError("usage", m);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? (v.filter((x) => typeof x === "string") as string[]) : []);

function needIds(c: Ctx, min = 1): string[] {
  if (c.args.length < min) throw usage("Give at least one question id.");
  return c.args;
}

const list = (qs: Question[]): Output => ({
  json: { questions: qs },
  pretty: qs.map(line).join("\n") || "(none)",
});

// ---- commands ---------------------------------------------------------------

async function cmdInit(c: Ctx): Promise<Output> {
  if (c.args.length) throw usage("'init' takes no positional arguments.");
  if (c.values["dry-run"]) throw usage("'init' has no --dry-run; use 'askpad setup vscode --dry-run' after init.");
  const dir = await initStore(c.io.cwd, { prefix: str(c.values.prefix) });
  const created = `Created ${dir}\nCommit .askpad/ and .gitattributes so questions travel with the code.`;
  if (!c.values.vscode) return { json: { ok: true, dir }, pretty: created };
  const vscode = await setupVscode(c.io.cwd, (await new Store(dir).readConfig()).ui.port);
  return { json: { ok: true, dir, vscode }, pretty: `${created}\n\n${setupReport(vscode)}` };
}

async function cmdSetup(c: Ctx): Promise<Output> {
  if (c.args.length !== 1 || c.args[0] !== "vscode") throw usage("Usage: askpad setup vscode [--dry-run]");
  // Editor files belong to the tree you are in; the port comes from the config the server will use.
  const root = dirname(findAskpadDir(c.io.cwd, { local: true }));
  const { ui } = await c.store().readConfig();
  const result: SetupResult = await setupVscode(root, ui.port, { dryRun: Boolean(c.values["dry-run"]) });
  return { json: { ok: true, ...result }, pretty: setupReport(result) };
}

function parseSuggest(items: string[]): Array<{ label: string; explanation?: string }> {
  return items.map((s) => {
    const i = s.indexOf("::");
    if (i < 0) return { label: s.trim() };
    const explanation = s.slice(i + 2).trim();
    return explanation ? { label: s.slice(0, i).trim(), explanation } : { label: s.slice(0, i).trim() };
  });
}

function recommendation(c: Ctx): QuestionInput["recommended"] | undefined {
  const key = str(c.values.recommend);
  const reason = str(c.values.reason);
  if (reason && !key) throw usage("--reason needs --recommend <key>.");
  return key ? (reason ? { key, reason } : { key }) : undefined;
}

async function cmdAdd(c: Ctx): Promise<Output> {
  const store = c.store();
  const jsonSrc = str(c.values.json);
  let inputs: QuestionInput[];
  if (jsonSrc !== undefined) {
    if (c.args.length) throw usage("Use either a title or --json, not both.");
    const text = jsonSrc === "-" ? await c.io.readStdin() : await readFile(jsonSrc, "utf8").catch(() => {
      throw new AskpadError("invalid", `Cannot read ${jsonSrc}.`);
    });
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new AskpadError("invalid", `--json: invalid JSON (${(e as Error).message})`);
    }
    inputs = Array.isArray(data) ? (data as QuestionInput[]) : [data as QuestionInput];
    if (!inputs.length) throw new AskpadError("invalid", "--json: the array is empty.");
  } else {
    if (c.args.length !== 1) throw usage("Give the question title as one quoted argument: askpad add \"Which library?\"");
    const input: QuestionInput = { title: c.args[0]! };
    const cats = strs(c.values.category);
    const sugg = parseSuggest(strs(c.values.suggest));
    if (str(c.values.context)) input.context = str(c.values.context)!;
    if (cats.length) input.categories = cats;
    if (str(c.values.source)) input.source = str(c.values.source)!;
    if (sugg.length) input.suggestions = sugg;
    const rec = recommendation(c);
    if (rec) input.recommended = rec;
    if (c.values.multi) input.mode = "multiple";
    inputs = [input];
  }
  return list(await store.create(inputs, c.by()));
}

function statusFilter(v: unknown): Status[] | undefined {
  const parts = strs(v).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  for (const p of parts) if (!STATUSES.includes(p as Status)) throw usage(`Unknown status ${JSON.stringify(p)}. Use: ${STATUSES.join(", ")}.`);
  return parts as Status[];
}

function buildFilter(c: Ctx, text?: string): Filter {
  const status = statusFilter(c.values.status);
  const f: Filter = {};
  if (c.values.deleted) f.onlyDeleted = true;
  else if (status) f.status = status;
  else if (!c.values.all) f.status = ["open", "later", "answered"];
  const cats = strs(c.values.category);
  if (cats.length) f.category = cats;
  if (str(c.values.source)) f.source = str(c.values.source)!;
  const q = text ?? str(c.values.query);
  if (q) f.text = q;
  return f;
}

async function cmdList(c: Ctx): Promise<Output> {
  if (c.args.length) throw usage("'list' takes no positional arguments; use -q <text> to search.");
  const state = await c.store().load();
  const qs = filterQuestions(state.questions, buildFilter(c));
  return { json: { count: qs.length, questions: qs }, pretty: qs.length ? qs.map(line).join("\n") + `\n\n${qs.length} question(s)` : "(none)" };
}

async function cmdSearch(c: Ctx): Promise<Output> {
  if (!c.args.length) throw usage("Give the text to search for: askpad search <text>");
  const state = await c.store().load();
  const f = buildFilter(c, c.args.join(" "));
  if (!c.values.status && !c.values.deleted) delete f.status; // search looks everywhere unless told otherwise
  const qs = filterQuestions(state.questions, f);
  return { json: { count: qs.length, questions: qs }, pretty: qs.length ? qs.map(line).join("\n") + `\n\n${qs.length} match(es)` : "(none)" };
}

async function cmdShow(c: Ctx): Promise<Output> {
  const ids = needIds(c);
  const state = await c.store().load();
  const qs = [...new Set(ids.map((id) => resolveQuestion(state, id)))];
  const withHistory = Boolean(c.values.history);
  const json = qs.map((q) => (withHistory ? { ...q, history: slimHistory(state.history.get(q) ?? []) } : q));
  const pretty = qs
    .map((q) => {
      let t = detail(q);
      if (withHistory) t += "\n\n  History:\n" + (state.history.get(q) ?? []).map((e) => `    ${e.at}  ${e.by}  ${e.op}${e.data ? " " + JSON.stringify(e.data) : ""}`).join("\n");
      return t;
    })
    .join("\n\n──────────\n\n");
  return { json: { questions: json }, pretty };
}

function slimHistory(events: AskpadEvent[]) {
  return events.map((e) => ({ op: e.op, at: e.at, by: e.by, ...(e.data ? { data: e.data } : {}) }));
}

async function cmdUpdate(c: Ctx): Promise<Output> {
  const v = c.values;
  const fields: Parameters<Store["update"]>[1] = {};
  if (str(v.title) !== undefined) fields.title = str(v.title)!;
  if (v["clear-context"]) fields.context = null;
  else if (str(v.context) !== undefined) fields.context = str(v.context)!;
  if (v["clear-source"]) fields.source = null;
  else if (str(v.source) !== undefined) fields.source = str(v.source)!;
  if (strs(v.category).length) fields.categories = strs(v.category);
  if (strs(v["add-category"]).length) fields.addCategories = strs(v["add-category"]);
  if (strs(v["remove-category"]).length) fields.removeCategories = strs(v["remove-category"]);
  if (strs(v.suggest).length) fields.suggestions = parseSuggest(strs(v.suggest));
  if (v["clear-recommend"]) fields.recommended = null;
  else {
    const rec = recommendation(c);
    if (rec) fields.recommended = rec;
  }
  if (v.multi && v.single) throw usage("Use only one of --multi and --single.");
  if (v.multi) fields.mode = "multiple";
  if (v.single) fields.mode = "single";
  if (Object.keys(fields).length === 0) throw usage("Nothing to update: give at least one field flag (see 'askpad update --help').");
  return list(await c.store().update(needIds(c), fields, c.by()));
}

async function cmdAnswer(c: Ctx): Promise<Output> {
  const ids = needIds(c);
  const v = c.values;
  const store = c.store();
  if (v.recommended) {
    if (strs(v.pick).length || str(v.other) !== undefined) throw usage("--recommended cannot be combined with --pick or --other.");
    return list(await store.acceptRecommended(ids, c.by()));
  }
  const picks = strs(v.pick).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
  const note = str(v.note);
  if (!picks.length && str(v.other) === undefined && note === undefined) throw usage("Give --pick, --other, --note or --recommended.");
  const a: { selected?: string[]; other?: string | null; note?: string | null } = { selected: picks };
  if (str(v.other) !== undefined) a.other = str(v.other)!;
  if (note !== undefined) a.note = note;
  return list(await store.answer(ids, a, c.by()));
}

async function cmdStatus(c: Ctx, status: "later" | "applied" | "open"): Promise<Output> {
  return list(await c.store().setStatus(needIds(c), status, c.by()));
}

async function cmdSimple(c: Ctx, op: "remove" | "restore"): Promise<Output> {
  return list(await c.store()[op](needIds(c), c.by()));
}

async function cmdRename(c: Ctx): Promise<Output> {
  if (c.args.length !== 2) throw usage("Usage: askpad rename <id> <new-slug>");
  const store = c.store();
  const { prefix } = await store.readConfig();
  return list([await store.rename(c.args[0]!, fullId(prefix, c.args[1]!), c.by())]);
}

async function cmdCategory(c: Ctx): Promise<Output> {
  const [sub, a, b] = c.args;
  const store = c.store();
  if (sub === "add" && a && !b) {
    const categories = await store.addCategory(a);
    return { json: { categories }, pretty: categories.join(", ") };
  }
  if (sub === "remove" && a && !b) {
    const r = await store.removeCategory(a, c.by());
    return { json: r, pretty: `Removed ${a}; updated ${r.changed.length} question(s).` };
  }
  if (sub === "rename" && a && b) {
    const r = await store.renameCategory(a, b, c.by());
    return { json: r, pretty: `Renamed ${a} -> ${b}; updated ${r.changed.length} question(s).` };
  }
  throw usage("Usage: askpad category add <name> | remove <name> | rename <old> <new>");
}

async function cmdUi(c: Ctx): Promise<Output> {
  const v = c.values;
  if (c.args.length) throw usage("'ui' takes no positional arguments.");
  const port = str(v.port);
  if (port !== undefined && !/^\d{1,5}$/.test(port)) throw usage(`Invalid --port ${JSON.stringify(port)}.`);
  const dir = c.store().dir;
  let server: RunningServer;
  try {
    server = await startServer({
      dir,
      host: str(v.host),
      port: port === undefined ? undefined : Number(port),
      allowedHosts: strs(v["allow-host"]),
      by: str(v.by),
    });
  } catch (e) {
    if (!(e instanceof AlreadyRunningError)) throw e;
    if (v.open) openBrowser(e.url);
    return { json: { ok: true, alreadyRunning: true, url: e.url, dir }, pretty: `Askpad UI is already running at ${e.url}` };
  }
  if (!["127.0.0.1", "localhost", "::1"].includes(server.host)) {
    c.io.err(`Warning: listening on ${server.host}; anyone who can reach this port and an allowed hostname can edit your questions.\n`);
  }
  c.io.onServer?.(server);
  if (v.open) openBrowser(server.url);
  return { json: { ok: true, url: server.url, dir }, pretty: `Askpad UI running at ${server.url}  (Ctrl+C to stop)` };
}

function openBrowser(url: string): void {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(cmd!, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    /* best effort */
  }
}
