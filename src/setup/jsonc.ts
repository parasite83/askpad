/**
 * Minimal JSONC (JSON with comments and trailing commas) reader and editor.
 * Edits splice the original text, so comments, formatting and unrelated entries stay as they are.
 */

export type Node = { start: number; end: number } & (
  | { type: "object"; props: Prop[] }
  | { type: "array"; items: Node[] }
  | { type: "value"; value: string | number | boolean | null }
);

export interface Prop {
  key: string;
  keyStart: number;
  keyEnd: number;
  value: Node;
}

export type ObjectNode = Extract<Node, { type: "object" }>;
export type ArrayNode = Extract<Node, { type: "array" }>;

const TOKEN = /"(?:[^"\\\u0000-\u001f]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

/** Position of the next character that is not whitespace or part of a comment. */
function skip(text: string, i: number): number {
  for (;;) {
    const c = text[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "﻿") i++;
    else if (text.startsWith("//", i)) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      if (close < 0) fail(text, i, "unterminated comment");
      i = close + 2;
    } else return i;
  }
}

function fail(text: string, at: number, what: string): never {
  throw new SyntaxError(`${what} on line ${text.slice(0, at).split("\n").length}`);
}

/** Parse a JSONC document. Returns null if it holds nothing but whitespace and comments. */
export function parseJsonc(text: string): Node | null {
  let i = skip(text, 0);
  if (i >= text.length) return null;
  const root = parseNode();
  i = skip(text, i);
  if (i < text.length) fail(text, i, "unexpected content");
  return root;

  function token(): { raw: string; start: number } {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(text);
    if (!m) fail(text, i, "unexpected content");
    const start = i;
    i += m[0].length;
    return { raw: m[0], start };
  }

  function parseNode(): Node {
    const start = i;
    const open = text[i];
    if (open !== "{" && open !== "[") {
      const t = token();
      return { type: "value", value: JSON.parse(t.raw) as string, start, end: i };
    }
    const close = open === "{" ? "}" : "]";
    const props: Prop[] = [];
    const items: Node[] = [];
    i = skip(text, i + 1);
    while (text[i] !== close) {
      if (open === "{") {
        if (text[i] !== '"') fail(text, i, "expected a property name");
        const k = token();
        const keyEnd = i;
        i = skip(text, i);
        if (text[i] !== ":") fail(text, i, "expected ':'");
        i = skip(text, i + 1);
        props.push({ key: JSON.parse(k.raw) as string, keyStart: k.start, keyEnd, value: parseNode() });
      } else items.push(parseNode());
      i = skip(text, i);
      if (text[i] === ",") i = skip(text, i + 1);
      else if (text[i] !== close) fail(text, i, `expected ',' or '${close}'`);
    }
    i++;
    return open === "{" ? { type: "object", props, start, end: i } : { type: "array", items, start, end: i };
  }
}

/** Plain value of a node. */
export function valueOf(node: Node): unknown {
  if (node.type === "value") return node.value;
  if (node.type === "array") return node.items.map(valueOf);
  return Object.fromEntries(node.props.map((p) => [p.key, valueOf(p.value)]));
}

/** The property with this name; the last one wins, as in VS Code. */
export function getProp(node: ObjectNode, key: string): Prop | undefined {
  return node.props.findLast((p) => p.key === key);
}

/** JSON for a new value: arrays of plain values stay on one line. */
export function format(value: unknown, unit = "  ", indent = "", eol = "\n"): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const inner = indent + unit;
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== "object")) return `[${value.map((v) => JSON.stringify(v)).join(", ")}]`;
    return `[${eol}${value.map((v) => inner + format(v, unit, inner, eol)).join("," + eol)}${eol}${indent}]`;
  }
  const entries = Object.entries(value);
  if (!entries.length) return "{}";
  return `{${eol}${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${format(v, unit, inner, eol)}`).join("," + eol)}${eol}${indent}}`;
}

export function replaceRange(text: string, start: number, end: number, replacement: string): string {
  return text.slice(0, start) + replacement + text.slice(end);
}

/** Add a property to an object (give `key`) or an item to an array, after the existing entries. */
export function append(text: string, node: ObjectNode | ArrayNode, value: unknown, key?: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /^([ \t]+)(?=["{[\]}])/m.exec(text)?.[1] ?? "  ";
  const lineIndent = (at: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))![0];
  const startsLine = (at: number) => text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trim() === "";
  const entry = (indent: string) => (key === undefined ? "" : `${JSON.stringify(key)}: `) + format(value, unit, indent, eol);

  const base = lineIndent(node.start);
  const close = node.end - 1;
  const children = node.type === "object" ? node.props.map((p) => ({ start: p.keyStart, end: p.value.end })) : node.items;
  const last = children.at(-1);

  if (!last) {
    // Keep any comments inside the empty container.
    const kept = text.slice(node.start + 1, close).trimEnd();
    const inner = base + unit;
    return replaceRange(text, node.start + 1, close, `${kept}${eol}${inner}${entry(inner)}${eol}${base}`);
  }

  const afterLast = skip(text, last.end);
  const trailingComma = text[afterLast] === ",";
  if (!text.slice(node.start, node.end).includes("\n")) {
    const at = trailingComma ? afterLast + 1 : last.end;
    return replaceRange(text, at, at, `${trailingComma ? "" : ","} ${entry(base)}${trailingComma ? "," : ""}`);
  }

  const indent = startsLine(last.start) ? lineIndent(last.start) : base + unit;
  // Insert after a comment that shares the last entry's line, so it stays with that entry.
  const tail = trailingComma ? afterLast + 1 : last.end;
  const comment = /(?:[ \t]*\/\*(?:(?!\*\/)[^\r\n])*\*\/)*(?:[ \t]*\/\/[^\r\n]*)?/y;
  comment.lastIndex = tail;
  const at = tail + comment.exec(text)![0].length;
  const added = `${eol}${indent}${entry(indent)}${trailingComma ? "," : ""}`;
  const out = replaceRange(text, at, at, added);
  return trailingComma ? out : replaceRange(out, last.end, last.end, ",");
}
