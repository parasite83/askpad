import { AskpadError } from "./errors.js";
import type { AskpadEvent, ClashSide, EventOp, Question, Status, Suggestion, Warning } from "./types.js";

const OPS: ReadonlySet<string> = new Set<EventOp>([
  "create", "update", "answer", "status", "rename", "delete", "restore",
]);

/** Line number of each parsed event, for reporting. */
const lineOf = new WeakMap<AskpadEvent, number>();

/** Parse data.jsonl text into events. Throws with a line number on any problem. Never repairs. */
export function parseLog(text: string, file = "data.jsonl"): AskpadEvent[] {
  if (text === "") return [];
  const endsWithNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (endsWithNewline) lines.pop();
  const events: AskpadEvent[] = [];
  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.trim() === "") return;
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch (e) {
      const last = i === lines.length - 1 && !endsWithNewline;
      const reason = (e as Error).message;
      if (last) {
        throw new AskpadError(
          "truncated_log",
          `${file}:${n}: last line is incomplete (a write was probably interrupted): ${reason}. ` +
            `Fix or remove that line by hand; askpad never repairs the log automatically.`,
        );
      }
      throw new AskpadError("corrupt_log", `${file}:${n}: invalid JSON (${reason})`);
    }
    const problem = checkEvent(obj);
    if (problem) throw new AskpadError("corrupt_log", `${file}:${n}: invalid event (${problem})`);
    lineOf.set(obj as AskpadEvent, n);
    events.push(obj as AskpadEvent);
  });
  return events;
}

function checkEvent(o: unknown): string | null {
  if (typeof o !== "object" || o === null || Array.isArray(o)) return "not an object";
  const e = o as Record<string, unknown>;
  if (e.v !== 1) return `unsupported version ${JSON.stringify(e.v)}`;
  if (typeof e.op !== "string" || !OPS.has(e.op)) return `unknown op ${JSON.stringify(e.op)}`;
  if (typeof e.id !== "string" || !e.id) return "missing id";
  if (typeof e.at !== "string" || Number.isNaN(Date.parse(e.at))) return "missing or bad timestamp";
  if (typeof e.by !== "string") return "missing 'by'";
  if (e.data !== undefined && (typeof e.data !== "object" || e.data === null)) return "bad data";
  return null;
}

export interface State {
  /** Questions in creation order. */
  questions: Question[];
  /** Any current id or alias -> question. */
  byId: Map<string, Question>;
  /** Events per question, in replay order. */
  history: Map<Question, AskpadEvent[]>;
  /** Problems found in the log that someone should fix. */
  warnings: Warning[];
}

export function emptyState(): State {
  return { questions: [], byId: new Map(), history: new Map(), warnings: [] };
}

/** Rebuild state. Events are ordered by timestamp, file order as tie-break. */
export function replay(events: AskpadEvent[]): State {
  const sorted = events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : a.i - b.i))
    .map((x) => x.e);
  const state = emptyState();
  for (const e of sorted) applyEvent(state, e);
  for (const w of state.warnings) describe(w, events);
  return state;
}

/** Apply one event to state. Tolerant: events that make no sense (after a merge) are ignored. */
export function applyEvent(state: State, e: AskpadEvent): void {
  const d = e.data ?? {};
  if (e.op === "create") {
    const owner = state.byId.get(e.id);
    if (owner) {
      // The same line twice (a merge can repeat it) is harmless; a different question is not.
      if (!state.history.get(owner)!.some((other) => sameEvent(other, e))) addClash(state, owner, e.id, e, "create", String(d.title ?? ""));
      return;
    }
    const q: Question = {
      id: e.id,
      title: String(d.title ?? ""),
      categories: Array.isArray(d.categories) ? (d.categories as string[]) : [],
      mode: d.mode === "multiple" ? "multiple" : "single",
      suggestions: Array.isArray(d.suggestions) ? (d.suggestions as Suggestion[]) : [],
      status: "open",
      deleted: false,
      aliases: [],
      createdAt: e.at,
      createdBy: e.by,
      updatedAt: e.at,
      updatedBy: e.by,
    };
    if (typeof d.context === "string") q.context = d.context;
    if (typeof d.source === "string") q.source = d.source;
    if (d.recommended && typeof d.recommended === "object") q.recommended = d.recommended as Question["recommended"];
    state.questions.push(q);
    state.byId.set(q.id, q);
    state.history.set(q, [e]);
    return;
  }
  const q = state.byId.get(e.id);
  if (!q) return;
  state.history.get(q)!.push(e);
  q.updatedAt = e.at;
  q.updatedBy = e.by;
  switch (e.op) {
    case "update": {
      if (typeof d.title === "string") q.title = d.title;
      if ("context" in d) setOpt(q, "context", d.context);
      if ("source" in d) setOpt(q, "source", d.source);
      if ("recommended" in d) setOpt(q, "recommended", d.recommended);
      if (Array.isArray(d.categories)) q.categories = d.categories as string[];
      if (d.mode === "single" || d.mode === "multiple") q.mode = d.mode;
      if (Array.isArray(d.suggestions)) q.suggestions = d.suggestions as Suggestion[];
      break;
    }
    case "answer": {
      const selected = Array.isArray(d.selected) ? (d.selected as string[]) : [];
      const other = typeof d.other === "string" && d.other !== "" ? d.other : null;
      const note = typeof d.note === "string" && d.note !== "" ? d.note : null;
      if (selected.length || other !== null || note !== null) q.answer = { selected, other, note };
      else delete q.answer;
      if (selected.length || other !== null) q.status = "answered";
      else if (q.status === "answered") q.status = "open";
      break;
    }
    case "status":
      if (isStatus(d.status)) q.status = d.status;
      break;
    case "rename": {
      const to = String(d.to ?? "");
      if (!to) break;
      const owner = state.byId.get(to);
      if (owner) {
        if (owner !== q) addClash(state, owner, to, e, "rename", titleAtCreation(state, q));
        break;
      }
      q.aliases.push(q.id);
      q.id = to;
      state.byId.set(to, q);
      break;
    }
    case "delete":
      q.deleted = true;
      break;
    case "restore":
      q.deleted = false;
      break;
  }
}

function sameEvent(a: AskpadEvent, b: AskpadEvent): boolean {
  return a.op === b.op && a.id === b.id && a.at === b.at && a.by === b.by && JSON.stringify(a.data) === JSON.stringify(b.data);
}

/** Titles come from the create event: later edits under a clashing id may belong to the other question. */
function titleAtCreation(state: State, q: Question): string {
  return String(state.history.get(q)![0]!.data?.title ?? "");
}

function side(e: AskpadEvent, title: string): ClashSide {
  return { line: lineOf.get(e) ?? 0, title, by: e.by, at: e.at };
}

function addClash(state: State, owner: Question, id: string, e: AskpadEvent, op: "create" | "rename", title: string): void {
  const claim = state.history.get(owner)!.find((x) => (x.op === "create" && x.id === id) || (x.op === "rename" && x.data?.to === id))!;
  const ignored = { op, ...side(e, title) };
  // A repeated copy of an ignored line is the same clash.
  if (state.warnings.some((w) => w.id === id && w.ignored.op === op && w.ignored.at === e.at && w.ignored.by === e.by && w.ignored.title === title)) return;
  state.warnings.push({ code: "duplicate_id", id, message: "", kept: side(claim, titleAtCreation(state, owner)), ignored, otherLines: [] });
}

/** Fill in the other lines and the message once the whole log has been read. */
function describe(w: Warning, events: AskpadEvent[]): void {
  const { id, kept, ignored } = w;
  const claims = new Set([kept.line, ignored.line]);
  w.otherLines = events.filter((e) => e.id === id).map((e) => lineOf.get(e) ?? 0).filter((n) => !claims.has(n));
  const name = (s: ClashSide) => `${JSON.stringify(s.title)} (by ${s.by}, line ${s.line})`;
  const others = w.otherLines.length ? `${w.otherLines.length > 1 ? "lines" : "line"} ${w.otherLines.join(", ")}` : "";
  const effect =
    ignored.op === "create"
      ? `${name(ignored)} was added with the same id and is hidden.`
      : `The rename of ${name(ignored)} to the same id is ignored, so it keeps its old id.`;
  const also = others ? ` Changes on ${others} are recorded under ${id} and all apply to the first question, whichever they were meant for.` : "";
  const where = ignored.op === "create" ? `the "id" on line ${ignored.line}` : `"to" on line ${ignored.line}`;
  w.message =
    `Duplicate id ${id}: it belongs to ${name(kept)}. ${effect}${also} ` +
    `To fix, edit .askpad/data.jsonl by hand: put an unused id in ${where}` +
    `${others ? `, and in the "id" of ${w.otherLines.length > 1 ? `any of ${others}` : `${others} if it was`} meant for that question` : ""}. ` +
    `'git blame .askpad/data.jsonl' shows which commit each line came from.`;
}

function setOpt(q: Question, key: "context" | "source" | "recommended", v: unknown): void {
  if (v === null || v === undefined) delete q[key];
  else (q as unknown as Record<string, unknown>)[key] = v;
}

function isStatus(s: unknown): s is Status {
  return s === "open" || s === "later" || s === "answered" || s === "applied";
}
