/**
 * Autosave state for one question's answer. No DOM access, so it can be unit-tested.
 *
 * The answer has two independently merged groups: the choice (suggestions + "Other") and the note.
 * A group that is being edited is never overwritten by a change from elsewhere; it is put in
 * conflict instead and not saved until the person picks a side.
 */
import type { Mode, Question } from "../core/types.js";

export interface Draft {
  picked: string[];
  otherOn: boolean;
  /** Kept while "Other" is switched off, so typed text does not vanish. */
  otherText: string;
  note: string;
}

export interface Choice {
  selected: string[];
  other: string | null;
}

/** An answer as the server stores it. */
export interface Saved {
  choice: Choice;
  note: string | null;
}

export type Group = "choice" | "note";
export type SaveState = "idle" | "pending" | "saving" | "saved" | "failed";

export interface Payload {
  selected: string[];
  other: string | null;
  /** Omitted to leave the stored note alone. */
  note?: string | null;
}

export interface Stored {
  base: Saved;
  draft: Draft;
}

const clean = (s: string): string | null => s.trim() || null;
const sameChoice = (a: Choice, b: Choice) => a.other === b.other && [...a.selected].sort().join("\n") === [...b.selected].sort().join("\n");

export function savedFrom(q: Pick<Question, "answer">): Saved {
  const a = q.answer;
  return { choice: { selected: a?.selected ?? [], other: a?.other ?? null }, note: a?.note ?? null };
}

/** Toggle a suggestion. In single mode picking one replaces the rest; picking it again clears it. */
export function pickSuggestion(d: Draft, mode: Mode, key: string): Partial<Draft> {
  const on = d.picked.includes(key);
  if (mode === "multiple") return { picked: on ? d.picked.filter((k) => k !== key) : [...d.picked, key] };
  return { picked: on ? [] : [key], otherOn: false };
}

export function toggleOther(d: Draft, mode: Mode, on = !d.otherOn): Partial<Draft> {
  return mode === "single" && on ? { otherOn: true, picked: [] } : { otherOn: on };
}

export class AnswerDraft {
  draft: Draft;
  base: Saved;
  conflict: { choice?: Choice; note?: { value: string | null } } = {};
  state: SaveState = "idle";
  error = "";
  private focused: Group | null = null;
  private inflight: Saved | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seenAt = "";
  private mode: Mode;
  private running: Promise<void> | null = null;

  constructor(
    q: Question,
    private readonly send: (p: Payload) => Promise<Question>,
    private readonly onChange: () => void = () => {},
    stored?: Stored,
    private readonly delay = 600,
  ) {
    this.mode = q.mode;
    this.base = stored?.base ?? savedFrom(q);
    this.draft = stored?.draft ?? { picked: [], otherOn: false, otherText: "", note: "" };
    if (!stored) this.adopt("choice", this.base), this.adopt("note", this.base);
    this.receive(q);
    if (this.dirty()) this.schedule(this.delay);
  }

  private mine(): Saved {
    const d = this.draft;
    return { choice: { selected: d.picked, other: d.otherOn ? clean(d.otherText) : null }, note: clean(d.note) };
  }

  private same(g: Group, a: Saved, b: Saved): boolean {
    return g === "choice" ? sameChoice(a.choice, b.choice) : a.note === b.note;
  }

  /** Single-choice "Other" picked but nothing typed yet: not worth saving (it would clear the answer). */
  private incomplete(): boolean {
    return this.mode === "single" && this.draft.otherOn && !this.draft.otherText.trim() && this.base.choice.other === null;
  }

  private groupDirty(g: Group): boolean {
    if (g === "choice" && this.incomplete()) return false;
    return !this.same(g, this.mine(), this.base);
  }

  /** True if there is a change that still has to reach the server. */
  dirty(): boolean {
    return this.groupDirty("choice") || this.groupDirty("note");
  }

  private adopt(g: Group, s: Saved): void {
    if (g === "note") this.draft = { ...this.draft, note: s.note ?? "" };
    else {
      const { selected, other } = s.choice;
      this.draft = { ...this.draft, picked: [...selected], otherOn: other !== null, otherText: other ?? this.draft.otherText };
    }
  }

  /** Merge in the current server version of the question. */
  receive(q: Question): void {
    if (q.updatedAt < this.seenAt) return; // an older response that arrived late
    this.seenAt = q.updatedAt;
    this.mode = q.mode;
    const theirs = savedFrom(q);
    for (const g of ["choice", "note"] as const) {
      const ours = this.same(g, theirs, this.mine()) || (this.inflight !== null && this.same(g, theirs, this.inflight));
      if (ours || this.same(g, theirs, this.base)) {
        this.setBase(g, theirs);
        delete this.conflict[g];
      } else if (this.groupDirty(g) || this.focused === g || (g === "choice" && this.incomplete())) {
        if (g === "choice") this.conflict.choice = theirs.choice;
        else this.conflict.note = { value: theirs.note };
      } else {
        this.setBase(g, theirs);
        this.adopt(g, theirs);
        delete this.conflict[g];
      }
    }
    this.onChange();
  }

  private setBase(g: Group, s: Saved): void {
    this.base = g === "choice" ? { ...this.base, choice: s.choice } : { ...this.base, note: s.note };
  }

  /** Apply a local edit. `immediate` for clicks; typing is saved after a pause. */
  edit(patch: Partial<Draft>, immediate = false): void {
    this.draft = { ...this.draft, ...patch };
    this.error = "";
    if (this.dirty()) {
      if (this.state !== "saving") this.state = "pending";
      this.schedule(immediate ? 0 : this.delay);
    } else if (this.state === "pending" || this.state === "failed") this.state = "idle";
    this.onChange();
  }

  focus(g: Group): void {
    this.focused = g;
  }

  blur(): void {
    this.focused = null;
    void this.flush();
  }

  keepMine(g: Group): void {
    const c = this.conflict[g];
    if (!c) return;
    this.base = g === "choice" ? { ...this.base, choice: this.conflict.choice! } : { ...this.base, note: this.conflict.note!.value };
    delete this.conflict[g];
    this.onChange();
    void this.flush();
  }

  useTheirs(g: Group): void {
    if (!this.conflict[g]) return;
    const theirs: Saved = { choice: this.conflict.choice ?? this.base.choice, note: this.conflict.note ? this.conflict.note.value : this.base.note };
    this.setBase(g, theirs);
    this.adopt(g, theirs);
    delete this.conflict[g];
    if (!this.dirty()) this.state = "idle";
    this.onChange();
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), ms);
  }

  /** Save now if there is something to save. Resolves when no save is running any more. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.running) return this.running;
    const choiceDue = !this.conflict.choice && this.groupDirty("choice");
    const noteDue = !this.conflict.note && this.groupDirty("note");
    if (!choiceDue && !noteDue) return Promise.resolve();
    this.running = this.save();
    return this.running;
  }

  private async save(): Promise<void> {
    const mine = this.mine();
    const choice = this.conflict.choice ?? (this.incomplete() ? this.base.choice : mine.choice);
    const withNote = !this.conflict.note;
    const sent: Saved = { choice, note: withNote ? mine.note : this.base.note };
    this.inflight = sent;
    this.state = "saving";
    this.error = "";
    this.onChange();
    let ok = false;
    try {
      const q = await this.send({ ...choice, ...(withNote ? { note: sent.note } : {}) });
      if (!this.conflict.choice) this.setBase("choice", sent);
      if (withNote) this.setBase("note", sent);
      this.receive(q);
      ok = true;
    } catch (e) {
      this.state = "failed";
      this.error = (e as Error).message;
    }
    this.inflight = null;
    this.running = null;
    if (ok) {
      this.state = this.dirty() ? "pending" : "saved";
      if (this.state === "pending") this.schedule(this.delay);
    }
    this.onChange();
  }

  /** What to keep in the browser so unsaved input survives a reload; null when nothing is unsaved. */
  persistable(): Stored | null {
    const unsaved = !this.same("choice", this.mine(), this.base) || !this.same("note", this.mine(), this.base) || this.incomplete();
    return unsaved ? { base: this.base, draft: this.draft } : null;
  }

  dispose(): void {
    clearTimeout(this.timer);
  }
}
