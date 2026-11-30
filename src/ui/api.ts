import type { Question, Warning } from "../core/types.js";

export interface Snapshot {
  project: string;
  by: string;
  categories: string[];
  questions: Question[];
  warnings: Warning[];
}

export interface WriteResult {
  questions: Question[];
  skipped?: Array<{ id: string; reason: string }>;
}

export async function request<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Cannot reach the Askpad server.");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: { message: string } }) | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? `Request failed (${res.status}).`);
  return data;
}
