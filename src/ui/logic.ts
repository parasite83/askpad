/** Pure helpers for the page: URL filters, visibility, grouping, selection and undo. */
import { filterQuestions } from "../core/queries.js";
import type { Question, Status } from "../core/types.js";

export const STATUSES: Status[] = ["open", "later", "answered", "applied"];

export interface View {
  status: Status[];
  category: string[];
  source: string;
  text: string;
  group: boolean;
}

export function parseView(search: string): View {
  const p = new URLSearchParams(search);
  return {
    status: p.getAll("status").filter((s): s is Status => STATUSES.includes(s as Status)),
    category: p.getAll("category"),
    source: p.get("source") ?? "",
    text: p.get("q") ?? "",
    group: p.get("group") !== "0",
  };
}

export function viewQuery(v: View): string {
  const p = new URLSearchParams();
  for (const s of v.status) p.append("status", s);
  for (const c of v.category) p.append("category", c);
  if (v.source) p.set("source", v.source);
  if (v.text) p.set("q", v.text);
  if (!v.group) p.set("group", "0");
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Changes when the filters (not the grouping) change. */
export const filterKey = (v: View) => viewQuery({ ...v, group: true });

/**
 * Questions to show: those matching the filters, plus those already shown under the same filters,
 * so a card does not vanish while someone is answering it. Deleted questions are never shown.
 */
export function visibleQuestions(all: Question[], v: View, shown: ReadonlySet<string>): Question[] {
  const matching = new Set(filterQuestions(all, v));
  return all.filter((q) => !q.deleted && (matching.has(q) || shown.has(keyOf(q))));
}

/** A key that survives renames. */
export const keyOf = (q: Question) => q.aliases[0] ?? q.id;

export interface Section {
  name: string;
  questions: Question[];
}

/** Each question appears once: under its first category that the filter asks for, else its first. */
export function groupOf(q: Question, wanted: string[]): string {
  return q.categories.find((c) => wanted.includes(c)) ?? q.categories[0] ?? "";
}

/** Sections in config order, uncategorized last. */
export function sections(list: Question[], order: string[], groupName: (q: Question) => string): Section[] {
  const by = new Map<string, Question[]>();
  for (const q of list) {
    const g = groupName(q);
    if (!by.has(g)) by.set(g, []);
    by.get(g)!.push(q);
  }
  const rank = (n: string) => (n === "" ? Infinity : order.includes(n) ? order.indexOf(n) : order.length);
  return [...by.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((name) => ({ name, questions: by.get(name)! }));
}

/** Select or clear `key`; with `anchor` (shift-click), do the same for everything between them. */
export function selectRange(selected: ReadonlySet<string>, order: string[], key: string, anchor: string | null): Set<string> {
  const next = new Set(selected);
  const on = !selected.has(key);
  const to = order.indexOf(key);
  const from = anchor === null ? to : order.indexOf(anchor);
  const range = from < 0 || to < 0 ? [key] : order.slice(Math.min(from, to), Math.max(from, to) + 1);
  for (const k of range) on ? next.add(k) : next.delete(k);
  return next;
}

export interface BulkRequest {
  action: "delete" | "restore" | "status" | "add-category" | "remove-category" | "accept-recommended";
  ids: string[];
  status?: "open" | "later" | "applied";
  category?: string;
}

export type UndoStep = { path: "/api/bulk"; body: BulkRequest } | { path: "/api/revert"; body: { snapshots: Array<Pick<Question, "id" | "status"> & { answer: Question["answer"] | null }> } };

/**
 * The request that reverses `req`, given the questions as they were before and the ids it changed.
 * Null if there is nothing to reverse.
 */
export function undoFor(req: BulkRequest, before: Question[], changed: string[]): UndoStep | null {
  const hit = before.filter((q) => changed.includes(q.id));
  const bulk = (action: BulkRequest["action"], list: Question[], category?: string): UndoStep | null =>
    list.length ? { path: "/api/bulk", body: { action, ids: list.map((q) => q.id), ...(category ? { category } : {}) } } : null;
  switch (req.action) {
    case "delete":
      return bulk("restore", hit);
    case "restore":
      return bulk("delete", hit);
    case "add-category":
      return bulk("remove-category", hit.filter((q) => !q.categories.includes(req.category!)), req.category);
    case "remove-category":
      return bulk("add-category", hit.filter((q) => q.categories.includes(req.category!)), req.category);
    default:
      return hit.length ? { path: "/api/revert", body: { snapshots: hit.map((q) => ({ id: q.id, status: q.status, answer: q.answer ?? null })) } } : null;
  }
}
