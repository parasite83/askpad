import { useState } from "preact/hooks";
import type { Question } from "../core/types.js";
import { pickSuggestion, toggleOther, type AnswerDraft, type Choice, type Group } from "./draft.js";
import { Markdown } from "./markdown.js";

interface Props {
  q: Question;
  draft: AnswerDraft;
  itemKey: string;
  selected: boolean;
  onSelect(shift: boolean): void;
  onAction(action: "defer" | "reopen" | "apply" | "delete"): void;
  onRetry(): void;
}

export function Card({ q, draft, itemKey, selected, onSelect, onAction, onRetry }: Props) {
  const [expanded, setExpanded] = useState(false);
  const d = draft.draft;
  const locked = q.status === "applied";
  const type = q.mode === "single" ? "radio" : "checkbox";
  const long = (q.context?.length ?? 0) > 280 || (q.context?.split("\n").length ?? 0) > 5;
  const text = (g: Group) => ({
    onFocus: () => draft.focus(g),
    onBlur: () => draft.blur(),
  });

  return (
    <article class={`card ${selected ? "selected" : ""}`} data-key={itemKey} tabIndex={-1} aria-label={`${q.id}: ${q.title}`}>
      <header>
        <label class="check" title="Select (shift-click for a range)">
          <input type="checkbox" class="select" checked={selected} onClick={(e) => onSelect(e.shiftKey)} aria-label={`Select ${q.id}`} />
        </label>
        <div class="heading">
          <h3>
            <Markdown inline text={q.title} />
          </h3>
          <div class="meta">
            <code>{q.id}</code>
            <span class={`badge ${q.status}`}>{q.status}</span>
            {q.categories.map((c) => (
              <span class="chip" key={c}>{c}</span>
            ))}
            {q.source && <Source value={q.source} />}
            <span title={`Created ${new Date(q.createdAt).toLocaleString()}`}>by {q.createdBy}</span>
          </div>
        </div>
        <SaveStatus draft={draft} onRetry={onRetry} />
      </header>

      {q.context && (
        <div class="context">
          <Markdown text={q.context} class={long && !expanded ? "clamp" : ""} />
          {long && (
            <button class="link" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
              {expanded ? "Show less" : "Show more"}
            </button>
          )}
        </div>
      )}

      <fieldset disabled={locked}>
        <legend class="sr">Answer</legend>
        {q.suggestions.map((s, i) => (
          <label class={`option ${d.picked.includes(s.key) ? "on" : ""}`} key={s.key}>
            <input type={type} name={`a-${itemKey}`} data-option={i + 1} checked={d.picked.includes(s.key)} onClick={() => draft.edit(pickSuggestion(draft.draft, q.mode, s.key), true)} />
            <span>
              <Markdown inline text={s.label} />
              {q.recommended?.key === s.key && <span class="rec">★ recommended</span>}
              {s.explanation && <Markdown inline text={s.explanation} class="explain" />}
              {q.recommended?.key === s.key && q.recommended.reason && <Markdown inline text={`Why: ${q.recommended.reason}`} class="explain" />}
            </span>
          </label>
        ))}
        <div class={`option other ${d.otherOn ? "on" : ""}`}>
          <input type={type} name={`a-${itemKey}`} data-other checked={d.otherOn} aria-label="Other" onClick={() => draft.edit(toggleOther(draft.draft, q.mode), true)} />
          <span class="field">
            <span aria-hidden="true">Other</span>
            <textarea
              data-field="other"
              rows={1}
              placeholder="Your own answer"
              aria-label="Other answer"
              value={d.otherText}
              onInput={(e) => {
                const value = e.currentTarget.value;
                draft.edit({ otherText: value, ...(value.trim() && !draft.draft.otherOn ? toggleOther(draft.draft, q.mode, true) : {}) });
              }}
              {...text("choice")}
            />
          </span>
        </div>
        {draft.conflict.choice && <Conflict draft={draft} group="choice" theirs={describe(q, draft.conflict.choice)} />}
        <label class="note">
          <span>Note</span>
          <textarea data-field="note" rows={1} placeholder="Optional" value={d.note} onInput={(e) => draft.edit({ note: e.currentTarget.value })} {...text("note")} />
        </label>
        {draft.conflict.note && <Conflict draft={draft} group="note" theirs={draft.conflict.note.value ?? "(empty)"} />}
      </fieldset>

      <footer>
        {locked && <span class="hint">Applied. Reopen to change the answer.</span>}
        {q.status === "open" && <button onClick={() => onAction("defer")}>Later</button>}
        {q.status === "answered" && <button onClick={() => onAction("apply")}>Mark applied</button>}
        {q.status !== "open" && <button onClick={() => onAction("reopen")}>Reopen</button>}
        <button class="danger" onClick={() => onAction("delete")}>Delete</button>
      </footer>
    </article>
  );
}

function Source({ value }: { value: string }) {
  return /^https?:\/\//i.test(value) ? (
    <a href={value} target="_blank" rel="noopener noreferrer">{value}</a>
  ) : (
    <span class="source">{value}</span>
  );
}

function SaveStatus({ draft, onRetry }: { draft: AnswerDraft; onRetry(): void }) {
  const held = draft.conflict.choice || draft.conflict.note;
  return (
    <div class={`save ${draft.state}`} role="status">
      {draft.state === "failed" ? (
        <>
          <span title={draft.error}>Save failed: {draft.error}</span> <button onClick={onRetry}>Retry</button>
        </>
      ) : held ? (
        "Not saved"
      ) : draft.state === "saving" || draft.state === "pending" ? (
        "Saving…"
      ) : draft.state === "saved" ? (
        "Saved ✓"
      ) : null}
    </div>
  );
}

function describe(q: Question, c: Choice): string {
  const parts = c.selected.map((k) => q.suggestions.find((s) => s.key === k)?.label ?? k);
  if (c.other) parts.push(c.other);
  return parts.join("; ") || "(no choice)";
}

function Conflict({ draft, group, theirs }: { draft: AnswerDraft; group: Group; theirs: string }) {
  const [show, setShow] = useState(false);
  return (
    <div class="conflict" role="alert">
      <span>The {group === "note" ? "note" : "answer"} was changed elsewhere.</span>
      <button onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
      <button onClick={() => draft.keepMine(group)}>Keep mine</button>
      {show && (
        <>
          <blockquote>{theirs}</blockquote>
          <button onClick={() => draft.useTheirs(group)}>Use theirs</button>
        </>
      )}
    </div>
  );
}
