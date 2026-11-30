import { randomInt } from "node:crypto";
import { closeSync, fsyncSync, openSync, readSync, fstatSync, writeSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AskpadError } from "./errors.js";
import { withLock } from "./lock.js";
import { DIR_NAME } from "./paths.js";
import { applyEvent, emptyState, parseLog, replay, type State } from "./replay.js";
import {
  DEFAULT_CONFIG,
  type Answer,
  type AskpadEvent,
  type Config,
  type Mode,
  type Question,
  type QuestionInput,
  type Suggestion,
  type Warning,
} from "./types.js";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Create .askpad/ in `root`. Returns the .askpad path. */
export async function initStore(root: string, opts: { prefix?: string } = {}): Promise<string> {
  const dir = join(root, DIR_NAME);
  try {
    await readFile(join(dir, "config.json"));
    throw new AskpadError("already_initialized", `${dir} already exists.`);
  } catch (e) {
    if (e instanceof AskpadError) throw e;
  }
  const prefix = opts.prefix ?? DEFAULT_CONFIG.prefix;
  if (!SLUG.test(prefix)) throw new AskpadError("invalid", `Invalid prefix ${JSON.stringify(prefix)}.`);
  await mkdir(dir, { recursive: true });
  const config: Config = { ...DEFAULT_CONFIG, prefix };
  await writeFile(join(dir, "config.json"), JSON.stringify(config, null, 2) + "\n");
  await writeFile(join(dir, "data.jsonl"), "", { flag: "a" });
  await writeFile(join(dir, ".gitignore"), "data.lock\n");
  // Union merge: appends from two branches combine instead of conflicting.
  const attrs = join(root, ".gitattributes");
  const line = `${DIR_NAME}/data.jsonl merge=union`;
  let existing = "";
  try {
    existing = await readFile(attrs, "utf8");
  } catch {
    /* none yet */
  }
  if (!existing.split("\n").some((l) => l.trim() === line)) {
    await writeFile(attrs, existing + (existing && !existing.endsWith("\n") ? "\n" : "") + line + "\n");
  }
  return dir;
}

/** Fields for `update`; null (or "") clears an optional field. */
export interface UpdateFields extends Omit<Partial<QuestionInput>, "id" | "context" | "source" | "recommended"> {
  context?: string | null;
  source?: string | null;
  recommended?: QuestionInput["recommended"] | null;
  /** Add/remove individual categories without replacing the whole list. */
  addCategories?: string[];
  removeCategories?: string[];
}

export type Mutation = AskpadEvent[] | AskpadEvent | null;

export class Store {
  readonly dataPath: string;
  readonly lockPath: string;
  readonly configPath: string;
  /** Warnings from the most recent read of the log. */
  warnings: Warning[] = [];

  constructor(readonly dir: string) {
    this.dataPath = join(dir, "data.jsonl");
    this.lockPath = join(dir, "data.lock");
    this.configPath = join(dir, "config.json");
  }

  async readConfig(): Promise<Config> {
    let raw: string;
    try {
      raw = await readFile(this.configPath, "utf8");
    } catch {
      throw new AskpadError("not_initialized", `Missing ${this.configPath}. Run \`askpad init\`.`);
    }
    try {
      const c = JSON.parse(raw) as Partial<Config>;
      return { ...DEFAULT_CONFIG, ...c, ui: { ...DEFAULT_CONFIG.ui, ...(c.ui ?? {}) } };
    } catch (e) {
      throw new AskpadError("invalid", `config.json: invalid JSON (${(e as Error).message})`);
    }
  }

  /** Replace config.json atomically, under the same lock as data writes. */
  async writeConfig(update: (c: Config) => Config | void): Promise<Config> {
    return withLock(this.lockPath, async () => {
      const cfg = await this.readConfig();
      const next = update(cfg) ?? cfg;
      await this.saveConfig(next);
      return next;
    });
  }

  private async saveConfig(next: Config): Promise<void> {
    const tmp = this.configPath + `.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2) + "\n");
    await rename(tmp, this.configPath);
  }

  // ---- categories ----------------------------------------------------------

  async addCategory(name: string): Promise<string[]> {
    const n = requireText(name, "category");
    const { result } = await this.mutate<string[]>((_s, config) => {
      if (config.categories.includes(n)) throw new AskpadError("conflict", `Category ${JSON.stringify(n)} already exists.`);
      const next = { ...config, categories: [...config.categories, n] };
      return { events: null, config: next, result: next.categories };
    });
    return result;
  }

  /** Remove a category from config and from every question that uses it. */
  async removeCategory(name: string, by: string): Promise<{ categories: string[]; changed: string[] }> {
    const { result } = await this.mutate<{ categories: string[]; changed: string[] }>((state, config) => {
      const users = state.questions.filter((q) => q.categories.includes(name));
      if (!config.categories.includes(name) && !users.length) throw new AskpadError("not_found", `No category ${JSON.stringify(name)}.`);
      const events = users.map((q) => ev("update", q.id, by, { categories: q.categories.filter((c) => c !== name) }));
      const next = { ...config, categories: config.categories.filter((c) => c !== name) };
      return { events, config: next, result: { categories: next.categories, changed: users.map((q) => q.id) } };
    });
    return result;
  }

  /** Rename a category in config and in every question that uses it (merges if `to` exists). */
  async renameCategory(from: string, to: string, by: string): Promise<{ categories: string[]; changed: string[] }> {
    const target = requireText(to, "new category name");
    const { result } = await this.mutate<{ categories: string[]; changed: string[] }>((state, config) => {
      const users = state.questions.filter((q) => q.categories.includes(from));
      if (!config.categories.includes(from) && !users.length) throw new AskpadError("not_found", `No category ${JSON.stringify(from)}.`);
      const swap = (list: string[]) => [...new Set(list.map((c) => (c === from ? target : c)))];
      const events = users.map((q) => ev("update", q.id, by, { categories: swap(q.categories) }));
      const next = { ...config, categories: swap(config.categories) };
      return { events, config: next, result: { categories: next.categories, changed: users.map((q) => q.id) } };
    });
    return result;
  }

  async events(): Promise<AskpadEvent[]> {
    let text = "";
    try {
      text = await readFile(this.dataPath, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    return parseLog(text);
  }

  async load(): Promise<State> {
    const state = replay(await this.events());
    this.warnings = state.warnings;
    return state;
  }

  /**
   * Read-validate-append under the lock. `fn` sees current state and returns the events to append
   * (it may throw AskpadError to reject). Events are written in one write call and fsynced.
   */
  async mutate<T = void>(fn: (state: State, config: Config) => { events: Mutation; result?: T; config?: Config }): Promise<{ events: AskpadEvent[]; state: State; result: T }> {
    return withLock(this.lockPath, async () => {
      const config = await this.readConfig();
      const state = await this.load();
      const out = fn(state, config);
      const events = out.events === null ? [] : Array.isArray(out.events) ? out.events : [out.events];
      if (events.length) {
        appendLines(this.dataPath, events.map((e) => JSON.stringify(e)));
        for (const e of events) applyEvent(state, e);
      }
      // Categories used by questions are registered in config automatically.
      let nextConfig = out.config ?? config;
      const used = events.flatMap((e) => (Array.isArray(e.data?.categories) ? (e.data!.categories as string[]) : []));
      const missing = used.filter((c) => !nextConfig.categories.includes(c));
      if (missing.length) nextConfig = { ...nextConfig, categories: [...nextConfig.categories, ...new Set(missing)] };
      if (nextConfig !== config) await this.saveConfig(nextConfig);
      return { events, state, result: out.result as T };
    });
  }

  // ---- operations ----------------------------------------------------------

  async create(inputs: QuestionInput | QuestionInput[], by: string): Promise<Question[]> {
    const list = Array.isArray(inputs) ? inputs : [inputs];
    const { state, result } = await this.mutate<string[]>((state, config) => {
      const used = new Set(state.byId.keys());
      const where = (i: number) => (list.length > 1 ? `item ${i}: ` : "");
      const items = list.map((input, i) => ({ data: normalizeInput(input, where(i)), id: undefined as string | undefined }));
      // Reserve the chosen ids first, so a random one never takes them.
      items.forEach((item, i) => {
        const slug: unknown = list[i]!.id;
        if (slug === undefined) return;
        if (typeof slug !== "string" || !SLUG.test(slug)) {
          throw new AskpadError("invalid", `${where(i)}invalid id ${JSON.stringify(slug)}: use letters, digits, '-' and '_'.`);
        }
        item.id = fullId(config.prefix, slug);
        if (used.has(item.id)) throw new AskpadError("conflict", `${where(i)}${item.id} is already in use.`);
        used.add(item.id);
      });
      const ids: string[] = [];
      const events = items.map(({ data, id = newId(config.prefix, used) }) => {
        used.add(id);
        ids.push(id);
        return ev("create", id, by, data);
      });
      return { events, result: ids };
    });
    return result.map((id) => state.byId.get(id)!);
  }

  async update(ids: string[], fields: UpdateFields, by: string): Promise<Question[]> {
    return this.each(ids, (q, id) => {
      const data: Record<string, unknown> = {};
      const f = fields as Record<string, unknown>;
      if (f.title !== undefined) data.title = requireText(f.title, "title");
      if ("context" in f) data.context = f.context === null || f.context === "" ? null : requireText(f.context, "context");
      if ("source" in f) data.source = f.source === null || f.source === "" ? null : requireText(f.source, "source");
      if (f.categories !== undefined) data.categories = normalizeCategories(f.categories);
      if (f.addCategories !== undefined || f.removeCategories !== undefined) {
        const base = (data.categories as string[] | undefined) ?? q.categories;
        const add = normalizeCategories(f.addCategories ?? []);
        const drop = new Set(normalizeCategories(f.removeCategories ?? []));
        data.categories = [...new Set([...base, ...add])].filter((c) => !drop.has(c));
      }
      if (f.mode !== undefined) data.mode = normalizeMode(f.mode);
      if (f.suggestions !== undefined) data.suggestions = normalizeSuggestions(f.suggestions as QuestionInput["suggestions"]);
      if ("recommended" in f) data.recommended = f.recommended ?? null;
      const suggestions = (data.suggestions as Suggestion[] | undefined) ?? q.suggestions;
      const rec = "recommended" in data ? (data.recommended as { key: string } | null) : q.recommended;
      if (rec && !suggestions.some((s) => s.key === rec.key)) {
        throw new AskpadError("invalid", `${id}: recommended key ${JSON.stringify(rec.key)} is not one of the suggestions.`);
      }
      if (Object.keys(data).length === 0) throw new AskpadError("invalid", "Nothing to update.");
      return [ev("update", q.id, by, data)];
    });
  }

  async answer(ids: string[], a: { selected?: string[]; other?: string | null; note?: string | null }, by: string): Promise<Question[]> {
    return this.each(ids, (q) => {
      if (q.status === "applied") throw new AskpadError("conflict", `${q.id} is already applied; \`reopen\` it before changing the answer.`);
      const selected = [...new Set(a.selected ?? [])];
      const other = a.other?.trim() ? a.other.trim() : null;
      for (const k of selected) {
        if (!q.suggestions.some((s) => s.key === k)) {
          throw new AskpadError("invalid", `${q.id}: unknown suggestion ${JSON.stringify(k)}. Valid: ${q.suggestions.map((s) => s.key).join(", ") || "(none)"}.`);
        }
      }
      if (q.mode === "single" && selected.length + (other ? 1 : 0) > 1) {
        throw new AskpadError("invalid", `${q.id} is single-choice: give one suggestion or an 'other' text, not several.`);
      }
      const note = a.note === undefined ? (q.answer?.note ?? null) : a.note?.trim() ? a.note.trim() : null;
      return [ev("answer", q.id, by, { selected, other, note })];
    });
  }

  /** Answer each question with its recommended suggestion. Fails (writing nothing) if any has none. */
  async acceptRecommended(ids: string[], by: string, skipped?: Skipped[]): Promise<Question[]> {
    return this.each(ids, (q) => {
      if (!q.recommended) throw new AskpadError("invalid", `${q.id} has no recommended suggestion.`);
      if (q.status === "applied") throw new AskpadError("conflict", `${q.id} is already applied; \`reopen\` it first.`);
      return [ev("answer", q.id, by, { selected: [q.recommended.key], other: null, note: q.answer?.note ?? null })];
    }, false, skipped);
  }

  async setStatus(ids: string[], status: "later" | "applied" | "open", by: string, skipped?: Skipped[]): Promise<Question[]> {
    return this.each(ids, (q) => {
      if (status === "later" && q.status !== "open") throw new AskpadError("conflict", `${q.id} is ${q.status}; only open questions can be deferred.`);
      if (status === "applied" && q.status !== "answered") throw new AskpadError("conflict", `${q.id} is ${q.status}; only answered questions can be marked applied.`);
      if (status === "open" && q.status === "open") throw new AskpadError("conflict", `${q.id} is already open.`);
      return [ev("status", q.id, by, { status })];
    }, false, skipped);
  }

  async rename(id: string, newId: string, by: string): Promise<Question> {
    const [q] = await this.each([id], (q, _id, state) => {
      if (!SLUG.test(newId)) throw new AskpadError("invalid", `Invalid id ${JSON.stringify(newId)}: use letters, digits, '-' and '_'.`);
      if (state.byId.has(newId)) throw new AskpadError("conflict", `${newId} is already in use.`);
      return [ev("rename", q.id, by, { to: newId })];
    });
    return q!;
  }

  async remove(ids: string[], by: string, skipped?: Skipped[]): Promise<Question[]> {
    return this.each(ids, (q) => {
      if (q.deleted) throw new AskpadError("conflict", `${q.id} is already deleted.`);
      return [ev("delete", q.id, by)];
    }, false, skipped);
  }

  async restore(ids: string[], by: string, skipped?: Skipped[]): Promise<Question[]> {
    return this.each(ids, (q) => {
      if (!q.deleted) throw new AskpadError("conflict", `${q.id} is not deleted.`);
      return [ev("restore", q.id, by)];
    }, true, skipped);
  }

  /**
   * Apply a per-question change to many ids atomically: all validate or none are written.
   * With `skipped`, a question that fails validation (or is deleted) is skipped and reported instead.
   */
  private async each(
    ids: string[],
    build: (q: Question, id: string, state: State) => AskpadEvent[],
    allowDeleted = false,
    skipped?: Skipped[],
  ): Promise<Question[]> {
    if (ids.length === 0) throw new AskpadError("invalid", "No ids given.");
    const { state, result } = await this.mutate<string[]>((state) => {
      const seen = new Set<Question>();
      const changed: string[] = [];
      const events: AskpadEvent[] = [];
      for (const id of ids) {
        const q = resolveQuestion(state, id);
        if (seen.has(q)) continue;
        seen.add(q);
        try {
          if (q.deleted && !allowDeleted) throw new AskpadError("conflict", `${q.id} is deleted; \`restore\` it first.`);
          events.push(...build(q, id, state));
          changed.push(q.id);
        } catch (e) {
          if (!skipped || !(e instanceof AskpadError)) throw e;
          skipped.push({ id: q.id, reason: e.message });
        }
      }
      return { events, result: changed };
    });
    // A rename changes the id, so look results up through the (now updated) alias map.
    return result.map((id) => state.byId.get(id)!);
  }

  /**
   * Put questions back to an earlier answer and status (used for undo). Writes ordinary events,
   * so the log stays append-only. Does not validate status transitions.
   */
  async revertTo(snapshots: Snapshot[], by: string): Promise<Question[]> {
    if (!snapshots.length) throw new AskpadError("invalid", "No snapshots given.");
    const { state, result } = await this.mutate<string[]>((state) => {
      const events: AskpadEvent[] = [];
      const ids: string[] = [];
      for (const snap of snapshots) {
        const q = resolveQuestion(state, snap.id);
        ids.push(q.id);
        if (!STATUS_SET.has(snap.status)) throw new AskpadError("invalid", `Bad status ${JSON.stringify(snap.status)}.`);
        const want = snap.answer ?? null;
        let status = q.status;
        if (JSON.stringify(q.answer ?? null) !== JSON.stringify(want)) {
          const a = want ?? { selected: [], other: null, note: null };
          events.push(ev("answer", q.id, by, { selected: a.selected, other: a.other, note: a.note }));
          if (a.selected.length || a.other) status = "answered";
          else if (status === "answered") status = "open";
        }
        if (status !== snap.status) events.push(ev("status", q.id, by, { status: snap.status }));
      }
      return { events, result: ids };
    });
    return result.map((id) => state.byId.get(id)!);
  }
}

export interface Skipped {
  id: string;
  reason: string;
}

export interface Snapshot {
  id: string;
  status: Question["status"];
  answer: Answer | null;
}

const STATUS_SET = new Set<string>(["open", "later", "answered", "applied"]);

// ---- helpers ----------------------------------------------------------------

/** Find a question by id, alias, or unique prefix (case-insensitive for prefixes). */
export function resolveQuestion(state: State, id: string): Question {
  const exact = state.byId.get(id);
  if (exact) return exact;
  const lower = id.toLowerCase();
  const matches = new Set<Question>();
  for (const [key, q] of state.byId) if (key.toLowerCase().startsWith(lower)) matches.add(q);
  if (matches.size === 1) return [...matches][0]!;
  if (matches.size === 0) throw new AskpadError("not_found", `No question matches ${JSON.stringify(id)}.`);
  const names = [...matches].slice(0, 6).map((q) => q.id).join(", ");
  throw new AskpadError("ambiguous_id", `${JSON.stringify(id)} matches ${matches.size} questions (${names}${matches.size > 6 ? ", ..." : ""}). Use more characters.`);
}

function ev(op: AskpadEvent["op"], id: string, by: string, data?: Record<string, unknown>): AskpadEvent {
  const e: AskpadEvent = { v: 1, op, id, at: new Date().toISOString(), by };
  if (data) e.data = data;
  return e;
}

/** "auth-library" -> "Q-auth-library"; a slug that already has the prefix is kept. */
export function fullId(prefix: string, slug: string): string {
  return slug.startsWith(`${prefix}-`) ? slug : `${prefix}-${slug}`;
}

function newId(prefix: string, used: Set<string>): string {
  for (let i = 0; i < 1000; i++) {
    let s = "";
    for (let j = 0; j < 4; j++) s += ALPHABET[randomInt(ALPHABET.length)];
    const id = `${prefix}-${s}`;
    if (!used.has(id)) return id;
  }
  throw new AskpadError("conflict", "Could not generate a unique id.");
}

function requireText(v: unknown, field: string): string {
  if (typeof v !== "string" || v.trim() === "") throw new AskpadError("invalid", `${field} must be a non-empty string.`);
  return v.trim();
}

function normalizeCategories(v: unknown): string[] {
  if (!Array.isArray(v) || v.some((c) => typeof c !== "string" || !c.trim())) {
    throw new AskpadError("invalid", "categories must be an array of non-empty strings.");
  }
  return [...new Set((v as string[]).map((c) => c.trim()))];
}

function normalizeMode(v: unknown): Mode {
  if (v === "single" || v === "multiple") return v;
  throw new AskpadError("invalid", `mode must be "single" or "multiple".`);
}

/** Give each suggestion a key (a, b, c, ...) if missing; keys must be unique. */
export function normalizeSuggestions(v: QuestionInput["suggestions"]): Suggestion[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new AskpadError("invalid", "suggestions must be an array.");
  const taken = new Set(v.map((s) => s?.key).filter((k): k is string => typeof k === "string"));
  let next = 0;
  const auto = () => {
    for (;;) {
      const n = next++;
      const k = n < 26 ? String.fromCharCode(97 + n) : `s${n}`;
      if (!taken.has(k)) {
        taken.add(k);
        return k;
      }
    }
  };
  const seen = new Set<string>();
  return v.map((s, i) => {
    if (!s || typeof s !== "object") throw new AskpadError("invalid", `suggestions[${i}] must be an object with a label.`);
    const label = requireText(s.label, `suggestions[${i}].label`);
    const key = s.key ?? auto();
    if (typeof key !== "string" || !SLUG.test(key)) throw new AskpadError("invalid", `suggestions[${i}].key ${JSON.stringify(key)} is invalid.`);
    if (seen.has(key)) throw new AskpadError("invalid", `Duplicate suggestion key ${JSON.stringify(key)}.`);
    seen.add(key);
    const out: Suggestion = { key, label };
    if (typeof s.explanation === "string" && s.explanation.trim()) out.explanation = s.explanation.trim();
    return out;
  });
}

function normalizeInput(input: QuestionInput, where: string): Record<string, unknown> {
  try {
    if (!input || typeof input !== "object") throw new AskpadError("invalid", "question must be an object.");
    const data: Record<string, unknown> = { title: requireText(input.title, "title") };
    if (input.context !== undefined && input.context !== "") data.context = requireText(input.context, "context");
    if (input.source !== undefined && input.source !== "") data.source = requireText(input.source, "source");
    data.categories = input.categories === undefined ? [] : normalizeCategories(input.categories);
    data.mode = input.mode === undefined ? "single" : normalizeMode(input.mode);
    const suggestions = normalizeSuggestions(input.suggestions);
    data.suggestions = suggestions;
    if (input.recommended) {
      const key = input.recommended.key;
      if (!suggestions.some((s) => s.key === key)) {
        throw new AskpadError("invalid", `recommended key ${JSON.stringify(key)} is not one of the suggestions (${suggestions.map((s) => s.key).join(", ") || "none"}).`);
      }
      data.recommended = input.recommended.reason ? { key, reason: input.recommended.reason } : { key };
    }
    return data;
  } catch (e) {
    if (e instanceof AskpadError && where) throw new AskpadError(e.code, where + e.message);
    throw e;
  }
}

/** Append lines in one write() call and fsync. Adds a leading newline if the file does not end with one. */
function appendLines(path: string, lines: string[]): void {
  const fd = openSync(path, "a+");
  try {
    const size = fstatSync(fd).size;
    let prefix = "";
    if (size > 0) {
      const b = Buffer.alloc(1);
      readSync(fd, b, 0, 1, size - 1);
      if (b[0] !== 0x0a) prefix = "\n";
    }
    writeSync(fd, prefix + lines.join("\n") + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export { emptyState };
