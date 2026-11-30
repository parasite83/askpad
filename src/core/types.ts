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
