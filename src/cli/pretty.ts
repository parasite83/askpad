import type { Question } from "../core/index.js";

const MARK: Record<string, string> = { open: "○", later: "◔", answered: "●", applied: "✓" };

export function line(q: Question): string {
  const cats = q.categories.length ? `  [${q.categories.join(", ")}]` : "";
  const rec = q.recommended ? `  ★${q.recommended.key}` : "";
  const del = q.deleted ? " (deleted)" : "";
  return `${MARK[q.status]} ${q.id}  ${q.status.padEnd(8)} ${q.title}${cats}${rec}${del}`;
}

export function detail(q: Question): string {
  const out: string[] = [line(q)];
  if (q.context) out.push("", indent(q.context));
  if (q.source) out.push("", `  source: ${q.source}`);
  if (q.suggestions.length) {
    out.push("", q.mode === "multiple" ? "  Suggestions (pick any):" : "  Suggestions (pick one):");
    for (const s of q.suggestions) {
      const picked = q.answer?.selected.includes(s.key) ? "[x]" : "[ ]";
      const star = q.recommended?.key === s.key ? " ★" : "";
      out.push(`    ${picked} ${s.key}) ${s.label}${star}${s.explanation ? ` — ${s.explanation}` : ""}`);
      if (star && q.recommended?.reason) out.push(`          recommended: ${q.recommended.reason}`);
    }
  }
  if (q.answer?.other) out.push(`    [x] other: ${q.answer.other}`);
  if (q.answer?.note) out.push("", `  note: ${q.answer.note}`);
  out.push("", `  created ${q.createdAt} by ${q.createdBy}; updated ${q.updatedAt} by ${q.updatedBy}`);
  if (q.aliases.length) out.push(`  aliases: ${q.aliases.join(", ")}`);
  return out.join("\n");
}

function indent(s: string): string {
  return s.split("\n").map((l) => "  " + l).join("\n");
}
