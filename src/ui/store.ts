/** Page data: the server snapshot, live updates, and one answer draft per question. */
import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import type { Question } from "../core/types.js";
import { request, type Snapshot, type WriteResult } from "./api.js";
import { AnswerDraft, type Stored } from "./draft.js";
import { keyOf } from "./logic.js";

function readStored(name: string): Stored | undefined {
  try {
    const s = JSON.parse(localStorage.getItem(name) ?? "null") as Stored | null;
    return s?.draft && s.base?.choice ? s : undefined;
  } catch {
    return undefined;
  }
}

function writeStored(name: string, s: Stored | null): void {
  try {
    if (s) localStorage.setItem(name, JSON.stringify(s));
    else localStorage.removeItem(name);
  } catch {
    /* storage full or blocked: the text is still in the field */
  }
}

export function useStore() {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [error, setError] = useState("");
  const [online, setOnline] = useState(true);
  const ref = useRef<ReturnType<typeof createStore> | null>(null);
  ref.current ??= createStore(() => redraw(0), setError);
  const store = ref.current;

  useEffect(() => {
    void store.refresh();
    const events = new EventSource("/api/events");
    const update = () => {
      setOnline(true);
      void store.refresh();
    };
    events.addEventListener("hello", update);
    events.addEventListener("change", update);
    events.onerror = () => setOnline(false);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      let unsaved = false;
      for (const d of store.drafts.values()) {
        if (!d.dirty()) continue;
        unsaved = true;
        void d.flush();
      }
      if (unsaved) e.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      events.close();
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, []);

  return { ...store, snapshot: store.get(), error, online };
}

function createStore(redraw: () => void, setError: (m: string) => void) {
  let snapshot: Snapshot | null = null;
  const drafts = new Map<string, AnswerDraft>();
  let loading: Promise<void> | null = null;
  let again = false;

  const storageName = (q: Question) => `askpad:draft:${snapshot!.project}:${keyOf(q)}:${q.createdAt}`;

  function draftFor(q: Question): AnswerDraft {
    const key = keyOf(q);
    let d = drafts.get(key);
    if (d) return d;
    const name = storageName(q);
    // The id can change (rename), so look the question up again at save time.
    const current = () => snapshot!.questions.find((x) => keyOf(x) === key) ?? q;
    let ready = false;
    const persist = () => {
      if (!ready) return;
      writeStored(name, d!.persistable());
      redraw();
    };
    d = new AnswerDraft(
      current(),
      async (payload) => {
        const r = await request<WriteResult>(`/api/questions/${encodeURIComponent(current().id)}/answer`, payload);
        merge(r.questions);
        return r.questions[0]!;
      },
      persist,
      readStored(name),
    );
    ready = true;
    writeStored(name, d.persistable());
    drafts.set(key, d);
    return d;
  }

  /** Take newer versions of some questions into the snapshot. */
  function merge(changed: Question[]): void {
    if (!snapshot) return;
    const by = new Map(changed.map((q) => [keyOf(q), q]));
    snapshot = { ...snapshot, questions: snapshot.questions.map((q) => by.get(keyOf(q)) ?? q) };
    redraw();
  }

  /** Reload everything. Calls made while one is running are folded into one more reload. */
  function refresh(): Promise<void> {
    if (loading) {
      again = true;
      return loading;
    }
    loading = (async () => {
      do {
        again = false;
        try {
          snapshot = await request<Snapshot>("/api/state");
          for (const q of snapshot.questions) drafts.get(keyOf(q))?.receive(q);
          setError("");
        } catch (e) {
          setError((e as Error).message);
        }
        redraw();
      } while (again);
      loading = null;
    })();
    return loading;
  }

  return { get: () => snapshot, drafts, draftFor, refresh };
}
