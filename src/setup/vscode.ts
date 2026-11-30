/** `askpad setup vscode`: make the web page reachable and started automatically in VS Code. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { AskpadError } from "../core/index.js";
import { append, format, getProp, parseJsonc, replaceRange, valueOf, type ArrayNode, type Node, type ObjectNode } from "./jsonc.js";

export const TASK_LABEL = "Askpad UI";
const PORT_LABEL = "Askpad";

/**
 * `npx` finds a project dependency first, then a global install. `--offline --no` stop it from
 * downloading anything when neither exists.
 */
const TASK = {
  label: TASK_LABEL,
  type: "shell",
  command: "npx --offline --no askpad ui --pretty",
  isBackground: true,
  problemMatcher: [],
  presentation: { reveal: "silent", panel: "dedicated" },
  runOptions: { runOn: "folderOpen" },
};

export interface Change {
  /** Where in the file, e.g. `remote.portsAttributes.4317.label`. */
  setting: string;
  action: "add" | "update";
  value: unknown;
  /** The value or key being replaced (updates only). */
  from?: unknown;
}

export interface Skip {
  setting: string;
  reason: string;
  current?: unknown;
  wanted?: unknown;
}

export interface FileResult {
  /** Path relative to the project root. */
  file: string;
  status: "created" | "updated" | "unchanged" | "skipped";
  changes: Change[];
  skipped: Skip[];
  /** Why the whole file was left alone. */
  reason?: string;
}

export interface SetupResult {
  root: string;
  port: number;
  dryRun: boolean;
  files: FileResult[];
}

/** One JSONC file being edited. Every edit re-parses, so node positions are always current. */
class Doc {
  readonly changes: Change[] = [];
  readonly skipped: Skip[] = [];
  constructor(public text: string) {}

  node(path: string[]): Node | undefined {
    let node = parseJsonc(this.text) ?? undefined;
    for (const key of path) node = node?.type === "object" ? getProp(node, key)?.value : undefined;
    return node;
  }

  skip(path: string[], reason: string, current?: unknown, wanted?: unknown): void {
    this.skipped.push({ setting: path.join("."), reason, current, wanted });
  }

  add(path: string[], value: unknown): void {
    const parent = this.node(path.slice(0, -1)) as ObjectNode;
    this.text = append(this.text, parent, value, path.at(-1)!);
    this.changes.push({ setting: path.join("."), action: "add", value });
  }

  /** Add the value if missing. A different existing value is reported, never replaced. */
  ensure(path: string[], value: unknown): void {
    const node = this.node(path);
    if (!node) return this.add(path, value);
    const current = valueOf(node);
    if (!isDeepStrictEqual(current, value)) this.skip(path, "already set to a different value", current, value);
  }

  /** Make sure an object exists at `path`. False (and reported) if something else is there. */
  object(path: string[]): boolean {
    const node = this.node(path);
    if (!node) this.add(path, {});
    else if (node.type !== "object") {
      this.skip(path, "expected an object", valueOf(node));
      return false;
    }
    return true;
  }

  /** `ensure` for each entry of the object at `path`, adding the whole object if it is missing. */
  merge(path: string[], entries: Record<string, unknown>): void {
    const node = this.node(path);
    if (!node) return this.add(path, entries);
    if (!this.object(path)) return;
    for (const [key, value] of Object.entries(entries)) this.ensure([...path, key], value);
  }

  /**
   * Askpad's entry in a ports-attributes object, found by its label. If it is under another port,
   * move it to the current one. Returns the ports it was moved from or left under.
   */
  portEntry(path: string[], port: number, attributes: Record<string, unknown>): { moved?: number; stale: number[] } {
    const key = String(port);
    const stale: number[] = [];
    let moved: number | undefined;
    if (this.node(path) && !this.object(path)) return { stale };
    const entries = (this.node(path) as ObjectNode | undefined)?.props ?? [];
    for (const p of entries) {
      const v = valueOf(p.value) as { label?: unknown } | null;
      if (p.key !== key && /^\d+$/.test(p.key) && v?.label === PORT_LABEL) stale.push(Number(p.key));
    }
    if (stale.length && !this.node([...path, key])) {
      moved = stale.shift()!;
      const prop = getProp(this.node(path) as ObjectNode, String(moved))!;
      this.text = replaceRange(this.text, prop.keyStart, prop.keyEnd, JSON.stringify(key));
      this.changes.push({ setting: [...path, key].join("."), action: "update", value: valueOf(prop.value), from: String(moved) });
    }
    for (const old of stale) this.skip([...path, String(old)], `old Askpad entry left in place; remove it by hand if port ${old} is no longer used`);
    if (this.node(path)) this.merge([...path, key], attributes);
    else this.add(path, { [key]: attributes });
    return { moved, stale };
  }
}

function editSettings(doc: Doc, port: number): void {
  doc.ensure(["remote.autoForwardPorts"], true);
  doc.ensure(["remote.autoForwardPortsSource"], "process");
  doc.portEntry(["remote.portsAttributes"], port, { label: PORT_LABEL, onAutoForward: "notify" });
}

function editTasks(doc: Doc): void {
  doc.ensure(["version"], "2.0.0");
  const tasks = doc.node(["tasks"]);
  if (!tasks) return doc.add(["tasks"], [TASK]);
  if (tasks.type !== "array") return doc.skip(["tasks"], "expected an array", valueOf(tasks));
  const index = tasks.items.findIndex((t) => (valueOf(t) as { label?: unknown } | null)?.label === TASK_LABEL);
  if (index < 0) {
    doc.text = append(doc.text, tasks, TASK);
    doc.changes.push({ setting: `tasks[${TASK_LABEL}]`, action: "add", value: TASK });
    return;
  }
  for (const [key, value] of Object.entries(TASK)) {
    const task = (doc.node(["tasks"]) as ArrayNode).items[index] as ObjectNode;
    const setting = `tasks[${TASK_LABEL}].${key}`;
    const prop = getProp(task, key);
    if (!prop) {
      doc.text = append(doc.text, task, value, key);
      doc.changes.push({ setting, action: "add", value });
    } else if (!isDeepStrictEqual(valueOf(prop.value), value)) {
      doc.skipped.push({ setting, reason: "already set to a different value", current: valueOf(prop.value), wanted: value });
    }
  }
}

function editDevcontainer(doc: Doc, port: number): void {
  const { moved } = doc.portEntry(["portsAttributes"], port, { label: PORT_LABEL });
  const list = doc.node(["forwardPorts"]);
  if (!list) return doc.add(["forwardPorts"], [port]);
  if (list.type !== "array") return doc.skip(["forwardPorts"], "expected an array", valueOf(list));
  const same = (v: unknown, p: number) => v === p || v === `localhost:${p}` || v === `127.0.0.1:${p}`;
  const present = list.items.some((n) => same(valueOf(n), port));
  const old = moved === undefined ? undefined : list.items.find((n) => same(valueOf(n), moved));
  if (old && !present) {
    doc.changes.push({ setting: "forwardPorts", action: "update", value: port, from: valueOf(old) });
    doc.text = replaceRange(doc.text, old.start, old.end, String(port));
  } else {
    if (old) doc.skip(["forwardPorts"], `old port ${moved} left in place; remove it by hand if it is no longer used`);
    if (!present) {
      doc.text = append(doc.text, list, port);
      doc.changes.push({ setting: "forwardPorts", action: "add", value: port });
    }
  }
}

const FILES: Array<{ file: string; create: boolean; edit: (doc: Doc, port: number) => void }> = [
  { file: ".vscode/settings.json", create: true, edit: editSettings },
  { file: ".vscode/tasks.json", create: true, edit: editTasks },
  // Only an existing dev container is changed; Askpad never creates one.
  { file: ".devcontainer/devcontainer.json", create: false, edit: editDevcontainer },
];

/** Merge Askpad's VS Code settings into the project at `root`. With `dryRun`, write nothing. */
export async function setupVscode(root: string, port: number, opts: { dryRun?: boolean } = {}): Promise<SetupResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AskpadError("invalid", `config.json: ui.port must be a port number from 1 to 65535, not ${format(port ?? null)}.`);
  }
  const dryRun = Boolean(opts.dryRun);
  const files: FileResult[] = [];
  for (const { file, create, edit } of FILES) {
    const path = join(root, file);
    const skipFile = (reason: string) => files.push({ file, status: "skipped", changes: [], skipped: [], reason });
    let before: string | undefined;
    try {
      before = await readFile(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        skipFile(`cannot read: ${(e as Error).message}`);
        continue;
      }
      if (!create) {
        skipFile("file does not exist");
        continue;
      }
    }
    let doc: Doc;
    try {
      let text = before ?? "{}\n";
      const parsed = parseJsonc(text);
      // An empty or comment-only file gets an object after what is there.
      if (!parsed) text += `${text && !text.endsWith("\n") ? "\n" : ""}{}\n`;
      else if (parsed.type !== "object") throw new SyntaxError("the top level is not an object");
      doc = new Doc(text);
      edit(doc, port);
      parseJsonc(doc.text); // never write something unreadable
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      skipFile(`cannot parse: ${e.message}`);
      continue;
    }
    const changed = doc.changes.length > 0;
    if (changed && !dryRun) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, doc.text);
    }
    const status = changed ? (before === undefined ? "created" : "updated") : doc.skipped.length ? "skipped" : "unchanged";
    files.push({ file, status, changes: doc.changes, skipped: doc.skipped });
  }
  return { root, port, dryRun, files };
}
