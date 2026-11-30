export type Status = "open" | "later" | "answered" | "applied";
export type Mode = "single" | "multiple";

export interface Suggestion {
  key: string;
  label: string;
  explanation?: string;
}

export interface Recommended {
  key: string;
  reason?: string;
}

export interface Answer {
  selected: string[];
  other: string | null;
  note: string | null;
}

/** Fields supplied when creating a question. */
export interface QuestionInput {
  /** Readable slug for the id, e.g. "auth-library". Random if omitted. */
  id?: string;
  title: string;
  context?: string;
  categories?: string[];
  source?: string;
  mode?: Mode;
  suggestions?: Array<{ key?: string; label: string; explanation?: string }>;
  recommended?: Recommended;
}

export type EventOp = "create" | "update" | "answer" | "status" | "rename" | "delete" | "restore";

export interface AskpadEvent {
  v: 1;
  op: EventOp;
  id: string;
  at: string;
  by: string;
  data?: Record<string, unknown>;
}

export interface Question {
  id: string;
  title: string;
  context?: string;
  categories: string[];
  source?: string;
  mode: Mode;
  suggestions: Suggestion[];
  recommended?: Recommended;
  status: Status;
  answer?: Answer;
  deleted: boolean;
  aliases: string[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

/**
 * Two events claim the same id, which a merge of two branches can cause. The earlier one has it;
 * the later `create` or `rename` is ignored until someone fixes the log by hand.
 */
export interface Warning {
  code: "duplicate_id";
  id: string;
  message: string;
  /** The question that has the id, and the line that gave it the id. */
  kept: ClashSide;
  /** The ignored event: after a "create" its question is hidden, after a "rename" it keeps its old id. */
  ignored: ClashSide & { op: "create" | "rename" };
  /** Other lines recorded under the id. All apply to the kept question, whichever they were meant for. */
  otherLines: number[];
}

export interface ClashSide {
  /** Line number in data.jsonl. */
  line: number;
  title: string;
  by: string;
  at: string;
}

export interface Config {
  version: 1;
  prefix: string;
  categories: string[];
  useMainTree: boolean;
  ui: { host: string; port: number; allowedHosts: string[]; /** author name for changes made in the UI */ by?: string };
}

export const DEFAULT_CONFIG: Config = {
  version: 1,
  prefix: "Q",
  categories: [],
  useMainTree: true,
  ui: { host: "127.0.0.1", port: 4317, allowedHosts: [] },
};
