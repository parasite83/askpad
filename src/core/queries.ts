import type { Question, Status } from "./types.js";

export interface Filter {
  status?: Status[];
  category?: string[];
  source?: string;
  text?: string;
  includeDeleted?: boolean;
  onlyDeleted?: boolean;
}

/** Filters combine with AND. Status/category lists match any of their values. */
export function filterQuestions(questions: Question[], f: Filter = {}): Question[] {
  const text = f.text?.toLowerCase().trim();
  const source = f.source?.toLowerCase();
  return questions.filter((q) => {
    if (f.onlyDeleted ? !q.deleted : q.deleted && !f.includeDeleted) return false;
    if (f.status?.length && !f.status.includes(q.status)) return false;
    if (f.category?.length && !f.category.some((c) => q.categories.includes(c))) return false;
    if (source && !(q.source ?? "").toLowerCase().includes(source)) return false;
    if (text && !haystack(q).includes(text)) return false;
    return true;
  });
}

function haystack(q: Question): string {
  const parts: Array<string | null | undefined> = [q.id, q.title, q.context, q.source, ...q.categories];
  for (const s of q.suggestions) parts.push(s.label, s.explanation);
  if (q.answer) parts.push(q.answer.other, q.answer.note);
  return parts.filter(Boolean).join("\n").toLowerCase();
}
