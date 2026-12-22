import { marked } from "marked";
import DOMPurify from "dompurify";

/** Markdown to safe HTML: no script, no handlers, whatever the file says. */
export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false, gfm: true }) as string;
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ["video", "source"],
    ADD_ATTR: ["controls", "autoplay", "muted", "loop", "playsinline", "poster"],
  });
}

const KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "default",
  "def", "elif", "else", "enum", "export", "extends", "false", "finally", "fn", "for",
  "from", "func", "function", "if", "impl", "import", "in", "interface", "let", "match",
  "new", "null", "package", "private", "pub", "public", "readonly", "return", "select",
  "static", "struct", "switch", "throw", "true", "try", "type", "typeof", "undefined",
  "var", "void", "where", "while", "with", "yield", "SELECT", "FROM", "WHERE", "JOIN",
  "INSERT", "UPDATE", "DELETE", "CREATE", "TABLE", "ORDER", "GROUP", "BY", "LIMIT",
]);

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
}

/**
 * Lightweight zero-dependency syntax tokenizer for offline code blocks.
 * Produces semantic `<span class="tok-*">` elements styled by `viewer.css`.
 */
export function highlightCode(raw: string): string {
  const pattern =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(pattern)) {
    const idx = m.index ?? 0;
    if (idx > last) out += escapeHtml(raw.slice(last, idx));
    const tok = m[0];
    const esc = escapeHtml(tok);
    if (tok.startsWith("//") || tok.startsWith("/*") || tok.startsWith("#")) {
      out += `<span class="tok-com">${esc}</span>`;
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      out += `<span class="tok-str">${esc}</span>`;
    } else if (/^\d/.test(tok)) {
      out += `<span class="tok-num">${esc}</span>`;
    } else if (KEYWORDS.has(tok)) {
      out += `<span class="tok-kw">${esc}</span>`;
    } else {
      out += esc;
    }
    last = idx + tok.length;
  }
  if (last < raw.length) out += escapeHtml(raw.slice(last));
  return out;
}

/** Enhance rendered `<pre><code>` and `<table>` elements inside a container. */
export function enhanceRenderedMarkdown(container: HTMLElement): void {
  container.querySelectorAll<HTMLPreElement>("pre").forEach((pre) => {
    const code = pre.querySelector("code");
    if (!code) return;
    const raw = code.textContent ?? "";
    const langMatch = code.className.match(/language-([A-Za-z0-9_+-]+)/);
    const lang = langMatch ? langMatch[1] : "";
    code.innerHTML = highlightCode(raw);

    const wrap = document.createElement("div");
    wrap.className = "fv-code-wrap";
    const bar = document.createElement("div");
    bar.className = "fv-code-bar";
    const label = document.createElement("span");
    label.className = "fv-code-lang";
    label.textContent = lang || "code";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "fv-code-copy";
    copy.textContent = "Copy";
    copy.addEventListener("click", () => {
      void navigator.clipboard?.writeText(raw).then(() => {
        copy.textContent = "Copied";
        setTimeout(() => {
          copy.textContent = "Copy";
        }, 1400);
      });
    });
    bar.append(label, copy);
    pre.parentNode?.insertBefore(wrap, pre);
    wrap.append(bar, pre);
  });

  container.querySelectorAll<HTMLTableElement>("table").forEach((table) => {
    if (table.parentElement?.classList.contains("fv-table-wrap")) return;
    const wrap = document.createElement("div");
    wrap.className = "fv-table-wrap";
    table.parentNode?.insertBefore(wrap, table);
    wrap.append(table);
  });
}
