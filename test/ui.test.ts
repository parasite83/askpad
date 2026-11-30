import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Question } from "../src/core/types.js";
import { AnswerDraft, pickSuggestion, toggleOther, type Payload } from "../src/ui/draft.js";
import { groupOf, parseView, sections, selectRange, undoFor, viewQuery, visibleQuestions } from "../src/ui/logic.js";

let clock = 0;
const question = (over: Partial<Question> = {}): Question => ({
  id: "Q-a",
  title: "t",
  categories: [],
  mode: "single",
  suggestions: [{ key: "a", label: "A" }, { key: "b", label: "B" }],
  status: "open",
  deleted: false,
  aliases: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "t",
  updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString(),
  updatedBy: "t",
  ...over,
});
const answer = (selected: string[] = [], other: string | null = null, note: string | null = null) => ({ answer: { selected, other, note } });

/** A server that records saves and echoes them back, trimmed as the real one stores them. */
function setup(q = question()) {
  const sent: Payload[] = [];
  const server = { fail: "", hold: null as null | Promise<void> };
  const draft = new AnswerDraft(q, async (p) => {
    sent.push(p);
    await server.hold;
    if (server.fail) throw new Error(server.fail);
    return question({ mode: q.mode, ...answer(p.selected, p.other, p.note ?? null) });
  });
  return { draft, sent, server };
}

describe("autosave", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("saves a click at once and typing after a pause", async () => {
    const { draft, sent } = setup();
    draft.edit(pickSuggestion(draft.draft, "single", "a"), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ selected: ["a"], other: null, note: null }]);
    draft.edit({ note: "he" });
    await vi.advanceTimersByTimeAsync(400);
    draft.edit({ note: "hello " });
    await vi.advanceTimersByTimeAsync(599);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[1]).toMatchObject({ note: "hello" });
    expect(draft.draft.note).toBe("hello "); // trimming on the server does not touch the field
    expect(draft.state).toBe("saved");
    expect(draft.persistable()).toBeNull();
  });

  it("does not clear the answer when Other is picked but still empty", async () => {
    const { draft, sent } = setup(question(answer(["a"])));
    draft.edit(toggleOther(draft.draft, "single", true), true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
    draft.edit({ otherText: "mine" });
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([{ selected: [], other: "mine", note: null }]);
  });

  it("keeps typed text when saving fails, and saves it on retry", async () => {
    const { draft, server, sent } = setup();
    server.fail = "disk full";
    draft.edit({ note: "keep me" });
    await vi.advanceTimersByTimeAsync(600);
    expect(draft.state).toBe("failed");
    expect(draft.error).toBe("disk full");
    expect(draft.persistable()?.draft.note).toBe("keep me");
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(1); // no retry loop
    server.fail = "";
    await draft.flush();
    expect(draft.state).toBe("saved");
  });

  it("restores unsaved input and saves it", async () => {
    const q = question();
    const sent: Payload[] = [];
    const stored = { base: { choice: { selected: [], other: null }, note: null }, draft: { picked: [], otherOn: false, otherText: "", note: "from before" } };
    const draft = new AnswerDraft(q, async (p) => (sent.push(p), question(answer([], null, p.note ?? null))), () => {}, stored);
    expect(draft.draft.note).toBe("from before");
    await vi.advanceTimersByTimeAsync(600);
    expect(sent[0]).toMatchObject({ note: "from before" });
  });

  it("takes outside changes into untouched fields", () => {
    const { draft } = setup();
    draft.receive(question(answer(["b"], null, "from cli")));
    expect(draft.draft).toMatchObject({ picked: ["b"], note: "from cli" });
    expect(draft.conflict).toEqual({});
  });

  it("never overwrites a field being typed in, and holds it until a side is chosen", async () => {
    const { draft, sent } = setup();
    draft.focus("note");
    draft.edit({ note: "mine" });
    draft.receive(question(answer(["b"], null, "theirs")));
    expect(draft.draft).toMatchObject({ picked: ["b"], note: "mine" });
    expect(draft.conflict.note).toEqual({ value: "theirs" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
    // Saving the other group leaves their note alone.
    draft.edit(pickSuggestion(draft.draft, "single", "a"), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent[0]).toEqual({ selected: ["a"], other: null });
  });

  it("keep mine saves my text; use theirs replaces it", async () => {
    const one = setup();
    one.draft.edit({ note: "mine" });
    one.draft.receive(question(answer([], null, "theirs")));
    one.draft.keepMine("note");
    await vi.advanceTimersByTimeAsync(0);
    expect(one.sent).toEqual([{ selected: [], other: null, note: "mine" }]);

    const two = setup();
    two.draft.edit({ note: "mine" });
    two.draft.receive(question(answer([], null, "theirs")));
    two.draft.useTheirs("note");
    await vi.advanceTimersByTimeAsync(1000);
    expect(two.draft.draft.note).toBe("theirs");
    expect(two.sent).toEqual([]);
  });

  it("protects a focused field even before anything is typed", () => {
    const { draft } = setup();
    draft.focus("note");
    draft.receive(question(answer([], null, "theirs")));
    expect(draft.draft.note).toBe("");
    expect(draft.conflict.note).toEqual({ value: "theirs" });
  });

  it("does not mistake its own write for an outside change, and ignores late responses", async () => {
    const old = question();
    const { draft, server, sent } = setup(old);
    let release!: () => void;
    server.hold = new Promise((r) => (release = r));
    draft.edit({ note: "one" });
    await vi.advanceTimersByTimeAsync(600);
    draft.edit({ note: "one two" });
    draft.receive(question(answer([], null, "one"))); // live update beats the response
    expect(draft.conflict).toEqual({});
    server.hold = null;
    release();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent.map((p) => p.note)).toEqual(["one", "one two"]);
    draft.receive(old);
    expect(draft.draft.note).toBe("one two");
    expect(draft.conflict).toEqual({});
  });
});

describe("page logic", () => {
  it("round-trips filters through the URL", () => {
    const v = { status: ["open" as const, "later" as const], category: ["a b", "x,y"], source: "src/x.ts", text: "why?", group: false };
    expect(parseView(viewQuery(v))).toEqual(v);
    expect(viewQuery(parseView(""))).toBe("");
    expect(parseView("?status=bogus").status).toEqual([]);
  });

  it("keeps shown cards visible until the filters change, but not deleted ones", () => {
    const q = question({ status: "answered" });
    const view = parseView("?status=open");
    expect(visibleQuestions([q], view, new Set())).toEqual([]);
    expect(visibleQuestions([q], view, new Set(["Q-a"]))).toEqual([q]);
    expect(visibleQuestions([{ ...q, deleted: true }], view, new Set(["Q-a"]))).toEqual([]);
  });

  it("groups each question once, in config order", () => {
    const list = [question({ id: "1" }), question({ id: "2", categories: ["ux", "infra"] }), question({ id: "3", categories: ["infra"] })];
    expect(sections(list, ["infra", "ux"], (q) => groupOf(q, [])).map((s) => s.name)).toEqual(["infra", "ux", ""]);
    expect(groupOf(list[1]!, ["infra"])).toBe("infra");
  });

  it("selects and clears ranges", () => {
    const order = ["a", "b", "c", "d"];
    const some = selectRange(new Set(["a"]), order, "c", "a");
    expect([...some]).toEqual(["a", "b", "c"]);
    expect([...selectRange(some, order, "b", "c")]).toEqual(["a"]);
  });

  it("builds reverse requests", () => {
    const before = [question({ id: "1", categories: ["x"] }), question({ id: "2" })];
    expect(undoFor({ action: "delete", ids: ["1", "2"] }, before, ["2"])).toEqual({ path: "/api/bulk", body: { action: "restore", ids: ["2"] } });
    expect(undoFor({ action: "add-category", category: "x", ids: ["1", "2"] }, before, ["1", "2"])).toEqual({ path: "/api/bulk", body: { action: "remove-category", category: "x", ids: ["2"] } });
    expect(undoFor({ action: "remove-category", category: "x", ids: ["2"] }, before, ["2"])).toBeNull();
    expect(undoFor({ action: "accept-recommended", ids: ["1"] }, before, ["1"])).toEqual({ path: "/api/revert", body: { snapshots: [{ id: "1", status: "open", answer: null }] } });
  });
});
