import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "preact/hooks";

// Agents write this text, so it is sanitized: no scripts, and nothing that could pose as page controls.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.hasAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

export function renderMarkdown(text: string, inline = false): string {
  const html = (inline ? marked.parseInline(text) : marked.parse(text)) as string;
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "dialog"],
    FORBID_ATTR: ["style", "class", "id", "name"],
  });
}

export function Markdown({ text, inline, class: cls }: { text: string; inline?: boolean; class?: string }) {
  const html = useMemo(() => renderMarkdown(text, inline), [text, inline]);
  const Tag = inline ? "span" : "div";
  return <Tag class={`md ${cls ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
