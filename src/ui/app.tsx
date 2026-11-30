import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Question, Status } from "../core/types.js";
import { request, type WriteResult } from "./api.js";
import { Card } from "./card.js";
import { pickSuggestion, toggleOther } from "./draft.js";
import { STATUSES, filterKey, groupOf, keyOf, parseView, sections, selectRange, undoFor, viewQuery, visibleQuestions, type BulkRequest, type UndoStep, type View } from "./logic.js";
import { useStore } from "./store.js";

interface Toast {
  message: string;
  undo?: UndoStep;
}

const cardEl = (key: string) => document.querySelector<HTMLElement>(`.card[data-key="${CSS.escape(key)}"]`);

export function App() {
  const store = useStore();
  const { snapshot } = store;
  const [view, setView] = useState<View>(() => parseView(location.search));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const [help, setHelp] = useState(false);
  const anchor = useRef<string | null>(null);
  const shown = useRef({ filter: "", keys: new Set<string>() });
  const groups = useRef(new Map<string, string>());
  const search = useRef<HTMLInputElement>(null);
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});

  useEffect(() => {
    history.replaceState(null, "", location.pathname + viewQuery(view));
  }, [view]);
  useEffect(() => {
    const onPop = () => setView(parseView(location.search));
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("popstate", onPop);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  useEffect(() => {
    if (snapshot) document.title = `Askpad · ${snapshot.project}`;
  }, [snapshot?.project]);

  if (!snapshot) return <main class="empty">{store.error || "Loading…"}</main>;

  const all = snapshot.questions;
  const live = all.filter((q) => !q.deleted);
  if (shown.current.filter !== filterKey(view)) shown.current = { filter: filterKey(view), keys: new Set() };
  const visible = visibleQuestions(all, view, shown.current.keys);
  for (const q of visible) shown.current.keys.add(keyOf(q));

  // A card being typed in stays in its section, so it does not move under the cursor.
  const focusedKey = document.activeElement?.closest<HTMLElement>(".card")?.dataset.key;
  const groupName = (q: Question) => {
    const k = keyOf(q);
    const held = k === focusedKey ? groups.current.get(k) : undefined;
    const name = held ?? groupOf(q, view.category);
    groups.current.set(k, name);
    return name;
  };
  const parts = view.group ? sections(visible, snapshot.categories, groupName) : [{ name: "", questions: visible }];
  const order = parts.flatMap((s) => (collapsed.has(s.name) ? [] : s.questions.map(keyOf)));
  const chosen = visible.filter((q) => selected.has(keyOf(q)));
  const categories = [...new Set([...snapshot.categories, ...live.flatMap((q) => q.categories)])];
  const sources = [...new Set(live.flatMap((q) => (q.source ? [q.source] : [])))].sort();

  /** Run a bulk action and offer to undo it. */
  async function act(body: BulkRequest) {
    const targets = () => store.get()!.questions.filter((q) => body.ids.includes(q.id));
    // Save pending input first, so the undo snapshot includes it.
    await Promise.all(targets().map((q) => store.drafts.get(keyOf(q))?.flush()));
    const before = targets();
    try {
      const r = await request<WriteResult>("/api/bulk", body);
      const changed = r.questions.map((q) => q.id);
      const undo = undoFor(body, before, changed) ?? undefined;
      const skipped = r.skipped?.length ? ` ${r.skipped.length} skipped: ${r.skipped[0]!.reason}` : "";
      setToast({ message: `${label(body)}: ${changed.length} question${changed.length === 1 ? "" : "s"}.${skipped}`, undo });
    } catch (e) {
      setToast({ message: `${label(body)} failed: ${(e as Error).message}` });
    }
    await store.refresh();
  }

  async function undo() {
    const step = toast?.undo;
    if (!step) return;
    setToast({ message: "Undoing…" });
    try {
      const r = await request<WriteResult>(step.path, step.body);
      const skipped = r.skipped?.length ? ` ${r.skipped.length} skipped: ${r.skipped[0]!.reason}` : "";
      setToast({ message: `Undone.${skipped}` });
    } catch (e) {
      setToast({ message: `Undo failed: ${(e as Error).message}`, undo: step });
    }
    await store.refresh();
  }

  const cardAction = (q: Question, a: "defer" | "reopen" | "apply" | "delete") =>
    void act(a === "delete" ? { action: "delete", ids: [q.id] } : { action: "status", status: a === "defer" ? "later" : a === "apply" ? "applied" : "open", ids: [q.id] });

  const select = (key: string, shift: boolean) => {
    setSelected(selectRange(selected, order, key, shift ? anchor.current : null));
    anchor.current = key;
  };

  keys.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    const typing = target.matches("textarea, select, input:not([type=checkbox]):not([type=radio])");
    if (e.key === "Escape") {
      setHelp(false);
      if (typing) (target.closest<HTMLElement>(".card") ?? document.body).focus(), target.blur();
      return;
    }
    if (typing) return;
    if (e.key === "?") return setHelp(!help);
    if (e.key === "/") return e.preventDefault(), search.current?.focus();
    if (e.key === "u") return void undo();
    const key = document.activeElement?.closest<HTMLElement>(".card")?.dataset.key;
    if (e.key === "j" || e.key === "k") {
      const i = key ? order.indexOf(key) : -1;
      const next = order[i < 0 ? 0 : Math.max(0, Math.min(order.length - 1, i + (e.key === "j" ? 1 : -1)))];
      const el = next ? cardEl(next) : null;
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
      return;
    }
    const q = visible.find((x) => keyOf(x) === key);
    if (!q || !key) return;
    if (e.key === "x") return select(key, e.shiftKey);
    if (e.key === "d") {
      if (q.status === "open") cardAction(q, "defer");
      return;
    }
    const draft = store.draftFor(q);
    if (e.key === "n") return e.preventDefault(), cardEl(key)?.querySelector<HTMLElement>("[data-field=note]")?.focus();
    if (q.status === "applied") return;
    if (e.key === "o") {
      e.preventDefault();
      draft.edit(toggleOther(draft.draft, q.mode, true), true);
      cardEl(key)?.querySelector<HTMLElement>("[data-field=other]")?.focus();
      return;
    }
    const s = /^[1-9]$/.test(e.key) ? q.suggestions[Number(e.key) - 1] : undefined;
    if (s) draft.edit(pickSuggestion(draft.draft, q.mode, s.key), true);
  };

  const count = (s: Status) => live.filter((q) => q.status === s).length;
  const done = count("answered") + count("applied");
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const filtered = view.status.length || view.category.length || view.source || view.text;

  return (
    <>
      <header class="top">
        <div class="title">
          <h1>Askpad · {snapshot.project}</h1>
          <button class="icon" onClick={() => setHelp(true)} title="Keyboard shortcuts (?)">?</button>
          <ThemeButton />
        </div>
        <div class="progress">
          <progress max={live.length || 1} value={done} aria-label="Answered" />
          <span>{done} of {live.length} answered</span>
        </div>
        <div class="filters">
          <input ref={search} type="search" placeholder="Search…  ( / )" aria-label="Search" value={view.text} onInput={(e) => setView({ ...view, text: e.currentTarget.value })} />
          <div class="statuses" role="group" aria-label="Status">
            {STATUSES.map((s) => (
              <button key={s} class="toggle" aria-pressed={view.status.includes(s)} onClick={() => setView({ ...view, status: toggle(view.status, s) })}>
                {s} <b>{count(s)}</b>
              </button>
            ))}
          </div>
          {categories.length > 0 && (
            <div class="statuses" role="group" aria-label="Category">
              {categories.map((c) => (
                <button key={c} class="toggle" aria-pressed={view.category.includes(c)} onClick={() => setView({ ...view, category: toggle(view.category, c) })}>
                  {c}
                </button>
              ))}
            </div>
          )}
          <div class="row">
            <select aria-label="Source" value={view.source} onChange={(e) => setView({ ...view, source: e.currentTarget.value })}>
              <option value="">All sources</option>
              {[...new Set([...sources, ...(view.source ? [view.source] : [])])].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <label>
              <input type="checkbox" checked={view.group} onChange={(e) => setView({ ...view, group: e.currentTarget.checked })} /> Group by category
            </label>
            <label>
              <input
                type="checkbox"
                checked={visible.length > 0 && chosen.length === visible.length}
                ref={(el) => {
                  if (el) el.indeterminate = chosen.length > 0 && chosen.length < visible.length;
                }}
                disabled={!visible.length}
                onClick={() => setSelected(chosen.length === visible.length ? new Set() : new Set(visible.map(keyOf)))}
              />{" "}
              Select all {filtered ? "filtered" : ""} ({visible.length})
            </label>
            {filtered ? (
              <button class="link" onClick={() => setView({ status: [], category: [], source: "", text: "", group: view.group })}>Clear filters</button>
            ) : null}
          </div>
        </div>
        {(!store.online || store.error) && <div class="offline" role="alert">{store.error || "Connection lost."} Reconnecting…</div>}
      </header>

      <main>
        {snapshot.warnings.map((w) => (
          <div key={`w:${w.id}:${w.ignored.line}`} class="log-warning" role="alert">{w.message}</div>
        ))}
        {visible.length === 0 && <p class="empty">{live.length ? "No questions match these filters." : "No questions yet. Add one with: askpad add \"…\""}</p>}
        {/* One flat keyed list, so a card keeps its DOM node when sections change. */}
        {parts.map((section) => (
          <Fragment key={`s:${section.name}`}>
            {view.group && (
              <h2>
                <button
                  aria-expanded={!collapsed.has(section.name)}
                  onClick={() => setCollapsed(new Set(toggle([...collapsed], section.name)))}
                >
                  {collapsed.has(section.name) ? "▸" : "▾"} {section.name || "Uncategorized"} ({section.questions.length})
                </button>
              </h2>
            )}
            {!collapsed.has(section.name) &&
              section.questions.map((q) => {
                const key = keyOf(q);
                const draft = store.draftFor(q);
                return (
                  <Card
                    key={key}
                    itemKey={key}
                    q={q}
                    draft={draft}
                    selected={selected.has(key)}
                    onSelect={(shift) => select(key, shift)}
                    onAction={(a) => cardAction(q, a)}
                    onRetry={() => void store.refresh().then(() => draft.flush())}
                  />
                );
              })}
          </Fragment>
        ))}
      </main>

      <div class="dock">
        {toast && (
          <div class="toast" role="status">
            <span>{toast.message}</span>
            {toast.undo && <button onClick={() => void undo()}>Undo (u)</button>}
            <button class="icon" aria-label="Dismiss" onClick={() => setToast(null)}>✕</button>
          </div>
        )}
        {chosen.length > 0 && <BulkBar chosen={chosen} categories={categories} act={act} clear={() => setSelected(new Set())} />}
      </div>

      {help && <Help close={() => setHelp(false)} />}
    </>
  );
}

function label(b: BulkRequest): string {
  switch (b.action) {
    case "delete": return "Deleted";
    case "restore": return "Restored";
    case "status": return `Set to ${b.status}`;
    case "add-category": return `Added “${b.category}”`;
    case "remove-category": return `Removed “${b.category}”`;
    case "accept-recommended": return "Accepted recommendations";
  }
}

function BulkBar({ chosen, categories, act, clear }: { chosen: Question[]; categories: string[]; act(b: BulkRequest): Promise<void>; clear(): void }) {
  const [name, setName] = useState("");
  const ids = chosen.map((q) => q.id);
  const used = categories.filter((c) => chosen.some((q) => q.categories.includes(c)));
  return (
    <div class="bulk" role="toolbar" aria-label="Bulk actions">
      <b>{chosen.length} selected</b>
      <button onClick={() => void act({ action: "accept-recommended", ids })}>Accept ★</button>
      <select
        aria-label="Set status"
        value=""
        onChange={(e) => {
          const status = e.currentTarget.value as "open" | "later" | "applied";
          e.currentTarget.value = "";
          void act({ action: "status", status, ids });
        }}
      >
        <option value="" disabled>Set status…</option>
        <option value="open">open</option>
        <option value="later">later</option>
        <option value="applied">applied</option>
      </select>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          void act({ action: "add-category", category: name.trim(), ids });
          setName("");
        }}
      >
        <input list="categories" placeholder="Category" aria-label="Category to add" value={name} onInput={(e) => setName(e.currentTarget.value)} />
        <datalist id="categories">
          {categories.map((c) => <option key={c} value={c} />)}
        </datalist>
        <button type="submit" disabled={!name.trim()}>Add</button>
      </form>
      <select
        aria-label="Remove category"
        value=""
        disabled={!used.length}
        onChange={(e) => {
          const category = e.currentTarget.value;
          e.currentTarget.value = "";
          void act({ action: "remove-category", category, ids });
        }}
      >
        <option value="" disabled>Remove category…</option>
        {used.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <button class="danger" onClick={() => void act({ action: "delete", ids })}>Delete</button>
      <button class="link" onClick={clear}>Clear</button>
    </div>
  );
}

type Theme = "auto" | "light" | "dark";

function ThemeButton() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme as Theme | undefined) ?? "auto");
  const next: Record<Theme, Theme> = { auto: "light", light: "dark", dark: "auto" };
  return (
    <button
      class="icon"
      title="Theme: auto follows the system"
      onClick={() => {
        const t = next[theme];
        if (t === "auto") delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = t;
        try {
          localStorage.setItem("askpad:theme", t);
        } catch {
          /* not remembered */
        }
        setTheme(t);
      }}
    >
      ◐ {theme}
    </button>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ["j / k", "Next / previous question"],
  ["1 – 9", "Pick a suggestion"],
  ["o", "Other"],
  ["n", "Note"],
  ["x", "Select (X for a range)"],
  ["d", "Later (defer)"],
  ["u", "Undo"],
  ["/", "Search"],
  ["Esc", "Leave a field"],
  ["?", "This help"],
];

function Help({ close }: { close(): void }) {
  return (
    <div class="overlay" onClick={close}>
      <div class="help" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
        <h2>Keyboard shortcuts</h2>
        <dl>
          {SHORTCUTS.map(([k, what]) => (
            <Fragment key={k}>
              <dt><kbd>{k}</kbd></dt>
              <dd>{what}</dd>
            </Fragment>
          ))}
        </dl>
        <button onClick={close} ref={(el) => el?.focus()}>Close</button>
      </div>
    </div>
  );
}
