/**
 * Markdown flattened into styled runs for a selectable text view.
 *
 * The long-press focus view shows a reply inside a read-only `TextInput` (native
 * selection handles) whose children are nested `Text` runs. iOS reports the selection
 * as offsets into the concatenated run text, so `plainText` is exactly the runs joined
 * together, nothing more and nothing less: `plainText.slice(start, end)` is what the
 * person selected, with no markdown symbols in it.
 */

export interface RichStyle {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  /** Inside a fenced code block. */
  block?: boolean;
  link?: boolean;
  quote?: boolean;
  heading?: 1 | 2 | 3;
}

export interface RichRun {
  text: string;
  style: RichStyle;
}

export interface RichText {
  runs: RichRun[];
  plainText: string;
}

const FENCE = /^\s{0,3}(```|~~~)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(\[[ xX]\]\s+)?(.*)$/;
const ORDERED = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const INLINE = new RegExp(
  [
    "(`+)([^`]+?)\\1", // 1,2 code
    "!\\[([^\\]]*)\\]\\([^)]*\\)", // 3 image alt
    "\\[([^\\]]+)\\]\\(([^)]*)\\)", // 4,5 link label + url
    "<((?:https?|file):\\/\\/[^>\\s]+)>", // 6 autolink
    "\\*\\*(.+?)\\*\\*", // 7 bold
    "__(.+?)__", // 8 bold
    "~~(.+?)~~", // 9 strike
    "\\*([^*\\s](?:[^*]*?[^*\\s])?)\\*", // 10 italic
    "_([^_\\s](?:[^_]*?[^_\\s])?)_", // 11 italic
    "(file:\\/\\/[^\\s)\\]>]+)", // 12 bare file url
    "\\\\([\\\\`*_{}\\[\\]()#+\\-.!~|>])", // 13 escape
  ].join("|"),
  "g",
);

// Letters, digits and underscore, without Unicode property escapes (older Hermes builds lack them).
const WORD = /[A-Za-z0-9_\u00C0-\u024F\u0370-\u1FFF\u3040-\u9FFF\uAC00-\uD7AF]/;

/** A file URL as the name a person would say: its last path part. */
export function fileLabel(url: string): string {
  let path = url.replace(/^file:\/\/(localhost)?/i, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the raw text when it isn't valid percent-encoding.
  }
  path = path.replace(/[#?].*$/, "").replace(/\/+$/, "");
  const name = path.split("/").pop();
  return name || path || url;
}

function push(out: RichRun[], text: string, style: RichStyle) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && sameStyle(last.style, style)) last.text += text;
  else out.push({ text, style });
}

function sameStyle(a: RichStyle, b: RichStyle): boolean {
  return (
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.strike === !!b.strike &&
    !!a.code === !!b.code &&
    !!a.block === !!b.block &&
    !!a.link === !!b.link &&
    !!a.quote === !!b.quote &&
    a.heading === b.heading
  );
}

function inline(text: string, style: RichStyle, out: RichRun[], depth = 0) {
  if (depth > 6) {
    push(out, text, style);
    return;
  }
  const re = new RegExp(INLINE.source, "g");
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index;
    const end = start + m[0].length;
    // `_x_` and `*x*` are emphasis only at word edges: snake_case and 2*3*4 stay as written.
    if (m[10] !== undefined || m[11] !== undefined) {
      const before = text[start - 1] ?? "";
      const after = text[end] ?? "";
      if ((before && WORD.test(before)) || (after && WORD.test(after))) {
        re.lastIndex = start + 1;
        continue;
      }
    }
    push(out, text.slice(at, start), style);
    if (m[2] !== undefined) push(out, m[2], { ...style, code: true });
    else if (m[3] !== undefined) push(out, m[3], style);
    else if (m[4] !== undefined) {
      const url = (m[5] ?? "").trim();
      const local = /^file:/i.test(url);
      inline(m[4], { ...style, link: !local || style.link }, out, depth + 1);
    } else if (m[6] !== undefined) {
      push(out, /^file:/i.test(m[6]) ? fileLabel(m[6]) : m[6], { ...style, link: true });
    } else if (m[7] !== undefined || m[8] !== undefined) inline(m[7] ?? m[8]!, { ...style, bold: true }, out, depth + 1);
    else if (m[9] !== undefined) inline(m[9], { ...style, strike: true }, out, depth + 1);
    else if (m[10] !== undefined || m[11] !== undefined)
      inline(m[10] ?? m[11]!, { ...style, italic: true }, out, depth + 1);
    else if (m[12] !== undefined) push(out, fileLabel(m[12]), style);
    else if (m[13] !== undefined) push(out, m[13], style);
    at = end;
  }
  push(out, text.slice(at), style);
}

/** Markdown as styled runs and the exact plain text they spell. */
export function richText(markdown: string): RichText {
  const runs: RichRun[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let fence: string | null = null;
  let blank = 0;
  let wrote = false;

  const startLine = () => {
    if (!wrote) return;
    // One empty line at most between blocks.
    push(runs, blank > 0 ? "\n\n" : "\n", {});
    blank = 0;
  };

  for (const raw of lines) {
    if (fence !== null) {
      if (FENCE.test(raw) && raw.trim().startsWith(fence)) {
        fence = null;
        continue;
      }
      if (!raw && !wrote) continue;
      startLine();
      push(runs, raw, { block: true, code: true });
      wrote = true;
      continue;
    }
    const opened = raw.match(FENCE);
    if (opened) {
      fence = opened[1]!;
      continue;
    }
    if (!raw.trim()) {
      if (wrote) blank += 1;
      continue;
    }
    if (RULE.test(raw) || (TABLE_SEPARATOR.test(raw) && raw.includes("|"))) continue;

    startLine();
    const heading = raw.match(HEADING);
    if (heading) {
      const level = Math.min(3, heading[1]!.length) as 1 | 2 | 3;
      inline(heading[2]!, { bold: true, heading: level }, runs);
      wrote = true;
      continue;
    }
    const quote = raw.match(QUOTE);
    if (quote) {
      inline(quote[1] ?? "", { quote: true, italic: true }, runs);
      wrote = true;
      continue;
    }
    const bullet = raw.match(BULLET);
    if (bullet) {
      const indent = "  ".repeat(Math.min(3, Math.floor((bullet[1] ?? "").length / 2)));
      const box = bullet[2] ? (/x/i.test(bullet[2]) ? "☑ " : "☐ ") : "";
      push(runs, `${indent}• ${box}`, {});
      inline(bullet[3] ?? "", {}, runs);
      wrote = true;
      continue;
    }
    const ordered = raw.match(ORDERED);
    if (ordered) {
      const indent = "  ".repeat(Math.min(3, Math.floor((ordered[1] ?? "").length / 2)));
      push(runs, `${indent}${ordered[2]}. `, {});
      inline(ordered[3] ?? "", {}, runs);
      wrote = true;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(raw)) {
      const cells = raw.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
      cells.forEach((cell, i) => {
        if (i > 0) push(runs, "   ", {});
        inline(cell, {}, runs);
      });
      wrote = true;
      continue;
    }
    inline(raw.trim(), {}, runs);
    wrote = true;
  }

  // Nothing trailing: what's shown is what's copied.
  while (runs.length > 0) {
    const last = runs[runs.length - 1]!;
    const trimmed = last.style.block ? last.text.replace(/\n+$/, "") : last.text.replace(/\s+$/, "");
    if (trimmed) {
      last.text = trimmed;
      break;
    }
    runs.pop();
  }
  return { runs, plainText: runs.map((r) => r.text).join("") };
}

/** Plain text as one unstyled run, for messages that aren't markdown (what the person typed). */
export function plainRich(text: string): RichText {
  const trimmed = text.replace(/\s+$/, "");
  return { runs: trimmed ? [{ text: trimmed, style: {} }] : [], plainText: trimmed };
}
