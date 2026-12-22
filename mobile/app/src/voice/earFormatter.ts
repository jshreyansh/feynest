/**
 * Turns what an agent wrote for a screen into what a person can take in by
 * ear: a verdict first, then at most two short sentences, then "more" pages.
 *
 * Pure and deterministic (no AI, no React Native), so it's tested on its own
 * (tests/mobile-glasses-voice.test.ts). Glasses mode, Phase 1 of
 * docs/architecture/meta-glasses-mode-plan.md §4.7.
 */

export type TurnOutcome = "success" | "error" | "interrupted";

export type Verdict = "Done." | "Blocked." | "Needs you." | "Failed." | "Stopped.";

export interface EarReply {
  verdict: Verdict;
  /** What's said first: the verdict, the gist, and a hint when there's more. */
  first: string;
  /** What "more" reads, one page at a time. */
  more: string[];
  /** The reply carried code, which stays on the phone. */
  hadCode: boolean;
}

/** About 12 seconds of speech. */
export const SPOKEN_WORD_CAP = 35;
export const SPOKEN_SENTENCE_CAP = 2;

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const ORDINALS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth"];

export function numberWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

function capital(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

const URL_RE = /\bhttps?:\/\/[^\s)>\]]+/gi;
// a/b/c.ext, ./a.ext, ~/x/y, or a bare name.ext with a code-ish extension.
const PATH_RE = /(?:~|\.{1,2})?(?:\/?[\w@.-]+\/)+[\w@.-]+|\b[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|swift|py|rs|go|rb|java|kt|css|scss|html|ya?ml|toml|lock|sh|txt|plist)\b/g;

/** One path or file name, as it's said: its base name without the extension. */
export function spokenPath(path: string): string {
  const base = path.replace(/\/+$/, "").split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  const name = dot > 0 ? base.slice(0, dot) : base;
  return name.replace(/^\.+/, "") || base;
}

/**
 * Inline markdown → plain words. Links keep their text, bare URLs become "a
 * link", paths become their base name, and markers go.
 */
export function speakable(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => (alt ? `a picture of ${alt}` : "a picture"))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<((?:https?:)[^>]+)>/g, "a link")
    .replace(URL_RE, "a link")
    .replace(/`([^`]*)`/g, (_, code: string) => code)
    .replace(PATH_RE, (m) => spokenPath(m))
    .replace(/(\*\*|__|~~)/g, "")
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/g, "$1$2")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\s*(->|=>|→)\s*/g, " to ")
    .replace(/\s+/g, " ")
    .trim();
}

type Block = { kind: "para"; text: string } | { kind: "list"; items: string[] } | { kind: "code" } | { kind: "heading"; text: string };

/** Splits markdown into the blocks speech cares about. Tables and rules are dropped. */
export function blocksOf(markdown: string): Block[] {
  const out: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let list: string[] | null = null;
  let inCode = false;

  const flushPara = () => {
    const text = para.join(" ").trim();
    if (text) out.push({ kind: "para", text });
    para = [];
  };
  const flushList = () => {
    if (list?.length) out.push({ kind: "list", items: list });
    list = null;
  };

  for (const line of lines) {
    const t = line.trim();
    if (/^(```|~~~)/.test(t)) {
      if (!inCode) {
        flushPara();
        flushList();
        out.push({ kind: "code" });
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (!t) {
      flushPara();
      flushList();
      continue;
    }
    if (/^\|.*\|$/.test(t) || /^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      flushPara();
      flushList();
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(t);
    if (heading) {
      flushPara();
      flushList();
      out.push({ kind: "heading", text: heading[1] });
      continue;
    }
    const item = /^(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(t);
    if (item) {
      flushPara();
      list ??= [];
      list.push(item[1]);
      continue;
    }
    if (list && /^\s{2,}/.test(line)) {
      // A wrapped list item.
      list[list.length - 1] += ` ${t}`;
      continue;
    }
    flushList();
    para.push(t.replace(/^>\s?/, ""));
  }
  flushPara();
  flushList();
  return out;
}

/** Sentences of plain text. Keeps "e.g." and version numbers whole. */
export function sentencesOf(text: string): string[] {
  const guarded = text.replace(/\b(e\.g|i\.e|etc|vs|approx)\./gi, (m) => m.replace(/\./g, "\u0000"));
  return guarded
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
}

function endSentence(s: string): string {
  const t = s.trim().replace(/[,:;\s-]+$/, "");
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** At most `words` words, ending cleanly on a sentence mark. */
export function capWords(text: string, words = SPOKEN_WORD_CAP): string {
  const parts = text.trim().split(/\s+/);
  if (parts.length <= words) return endSentence(text);
  return endSentence(parts.slice(0, words).join(" "));
}

/** Groups sentences into pages of ≤ 2 sentences and ≤ ~35 words. */
function pages(sentences: string[]): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let count = 0;
  for (const s of sentences) {
    const n = s.split(/\s+/).length;
    if (cur.length && (cur.length >= SPOKEN_SENTENCE_CAP || count + n > SPOKEN_WORD_CAP)) {
      out.push(cur.join(" "));
      cur = [];
      count = 0;
    }
    cur.push(n > SPOKEN_WORD_CAP ? capWords(s) : endSentence(s));
    count += Math.min(n, SPOKEN_WORD_CAP);
  }
  if (cur.length) out.push(cur.join(" "));
  return out;
}

function verdictOf(outcome: TurnOutcome | undefined, gist: string): Verdict {
  if (outcome === "error") return "Failed.";
  if (outcome === "interrupted") return "Stopped.";
  const lead = gist.slice(0, 400);
  if (/\?\s*$/.test(lead.split(/\n/)[0] ?? "") || /\b(need|needs) (you|your)\b|\bwaiting (on|for) you\b|\bcan you\b|\bshould i\b|\bdo you want\b/i.test(lead)) {
    return "Needs you.";
  }
  if (/\b(blocked|can(?:no|')t|couldn't|could not|unable to|failed to|isn't possible)\b/i.test(lead)) return "Blocked.";
  return "Done.";
}

/** The list as speech: "Three things. First, a. Second, b." with the rest left for "more". */
function listPages(items: string[]): { lead: string; rest: string[] } {
  const spoken = items.map((i) => capWords(speakable(i), 18));
  const n = spoken.length;
  const said = (i: number) => `${ORDINALS[i] ?? `Number ${i + 1}`}, ${spoken[i].charAt(0).toLowerCase()}${spoken[i].slice(1)}`;
  if (n === 1) return { lead: spoken[0], rest: [] };
  const count = `${capital(numberWord(n))} things.`;
  return { lead: `${count} ${said(0)}`, rest: spoken.slice(1).map((_, i) => said(i + 1)) };
}

/**
 * The reply, for the ear. `first` leads with the verdict and is capped at two
 * sentences or ~35 words; everything else waits for "more".
 */
export function formatReply(text: string, outcome?: TurnOutcome): EarReply {
  const blocks = blocksOf(text ?? "");
  const hadCode = blocks.some((b) => b.kind === "code");
  const codeCount = blocks.filter((b) => b.kind === "code").length;

  // Everything that can be said, in order, as pages.
  const queue: string[] = [];
  let leadDone = false;
  let lead = "";
  for (const b of blocks) {
    if (b.kind === "code") continue;
    if (b.kind === "heading") {
      // Headings frame what follows; they're not news on their own.
      continue;
    }
    if (b.kind === "para") {
      const ps = pages(sentencesOf(speakable(b.text)));
      if (!leadDone) {
        lead = ps.shift() ?? "";
        leadDone = !!lead;
      }
      queue.push(...ps);
      continue;
    }
    const { lead: listLead, rest } = listPages(b.items);
    if (!leadDone) {
      lead = listLead;
      leadDone = true;
    } else {
      queue.push(listLead);
    }
    queue.push(...rest);
  }

  const verdict = verdictOf(outcome, lead);
  const codeLine = codeCount === 0 ? null : codeCount === 1 ? "There's code on your phone." : `There are ${numberWord(codeCount)} code blocks on your phone.`;
  const gist = lead || (outcome === "error" ? "It didn't finish." : "");
  let first = [verdict, gist].filter(Boolean).join(" ");
  // With nothing else to page through, the code note rides along with the gist.
  if (queue.length) first += " Say more for the rest.";
  else if (codeLine) first += ` ${codeLine}`;
  const more = queue.length && codeLine ? [...queue, codeLine] : queue;
  return { verdict, first, more, hadCode };
}

/** Page `page` of a reply: 0 is `first`, then each "more". Null when there's nothing left. */
export function pageOf(reply: Pick<EarReply, "first" | "more">, page: number): string | null {
  if (page <= 0) return reply.first;
  const line = reply.more[page - 1];
  if (line === undefined) return null;
  return page < reply.more.length ? `${line} Say more for the rest.` : line;
}

/**
 * The short read-back before a free-form message goes: its first `words`
 * words, with an ellipsis when it's longer.
 */
export function readBackPreview(text: string, words = 12): string {
  const plain = speakable(text).replace(/[.!?]+$/, "");
  const parts = plain.split(/\s+/).filter(Boolean);
  if (parts.length <= words) return plain;
  return `${parts.slice(0, words).join(" ")}…`;
}

/** An option list as speech: "staging, or skip." / "lint, tests, or build." */
export function spokenChoices(labels: readonly string[], joiner: "or" | "and" = "or"): string {
  const said = labels.map((l) => speakable(l)).filter(Boolean);
  if (said.length <= 1) return said[0] ?? "";
  if (said.length === 2) return `${said[0]} ${joiner} ${said[1]}`;
  return `${said.slice(0, -1).join(", ")}, ${joiner} ${said[said.length - 1]}`;
}
