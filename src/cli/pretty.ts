import type { Question } from "../core/index.js";
import type { SetupResult } from "../setup/vscode.js";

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

export function setupReport(r: SetupResult): string {
  const out = [r.dryRun ? `Dry run for port ${r.port}: nothing was written.` : `VS Code setup for port ${r.port}`];
  const would = (s: string) => (r.dryRun && (s === "created" || s === "updated") ? `would be ${s}` : s);
  for (const f of r.files) {
    out.push("", `${f.file}: ${would(f.status)}${f.reason ? ` (${f.reason})` : ""}`);
    for (const c of f.changes) {
      const from = c.from === undefined ? "" : ` (was ${JSON.stringify(c.from)})`;
      out.push(`  ${c.action === "add" ? "+" : "~"} ${c.setting} = ${JSON.stringify(c.value)}${from}`);
    }
    for (const s of f.skipped) {
      const values = s.current === undefined ? "" : `: is ${JSON.stringify(s.current)}${s.wanted === undefined ? "" : `, Askpad wants ${JSON.stringify(s.wanted)}`}`;
      out.push(`  ! ${s.setting} left alone, ${s.reason}${values}`);
    }
  }
  return out.join("\n");
}
