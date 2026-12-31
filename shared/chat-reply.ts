/**
 * Clean quoted reply helpers shared between composer, thread rendering,
 * and message sending. Uses plain Markdown blockquote syntax so the wire
 * text reads naturally in CLI terminals, transcripts, and mobile clients,
 * while Chat View can render the leading quote as a calm reference strip.
 */

export interface ChatReplyQuote {
  messageId: string;
  role: "user" | "assistant";
  /** Display speaker name, e.g. "You", "Claude", "Codex". */
  authorLabel?: string;
  /** Compact plain-text excerpt of what is being replied to. */
  excerpt: string;
}

export interface ParsedQuotedReply {
  /** Optional speaker label if present in the quote header. */
  author?: string;
  /** The quoted excerpt text (without leading `> ` markers). */
  quote: string;
  /** The user's reply body below the quote. */
  body: string;
}

const MAX_EXCERPT_CHARS = 180;

/** Collapses whitespace and strips basic markdown markers into a calm 1-line excerpt. */
export function extractReplyExcerpt(text: string, maxChars = MAX_EXCERPT_CHARS): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Formats a quoted reply into clean Markdown for sending to any agent.
 * Returns `body` unchanged if the quote excerpt is empty.
 */
export function formatQuotedReply(quote: ChatReplyQuote | null | undefined, body: string): string {
  const trimmedBody = body.trim();
  if (!quote) return trimmedBody;
  const excerpt = extractReplyExcerpt(quote.excerpt, MAX_EXCERPT_CHARS);
  if (!excerpt) return trimmedBody;
  const author = (quote.authorLabel ?? "").replace(/[\r\n:]/g, "").trim();
  const header = author ? `> Replying to ${author}: ${excerpt}` : `> ${excerpt}`;
  return trimmedBody ? `${header}\n\n${trimmedBody}` : header;
}

/**
 * Parses a leading single- or multi-line Markdown blockquote reply at the
 * start of a user message so Chat View can render it as a quiet quote strip.
 */
export function parseQuotedReply(text: string): ParsedQuotedReply | null {
  if (!text.startsWith("> ")) return null;
  const split = text.indexOf("\n\n");
  if (split < 0) return null;
  const head = text.slice(0, split);
  const body = text.slice(split + 2);
  if (!body.trim()) return null;
  const lines = head.split("\n");
  if (!lines.every((line) => line.startsWith("> ") || line === ">")) return null;
  const rawQuote = lines
    .map((line) => (line.startsWith("> ") ? line.slice(2) : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!rawQuote) return null;
  const match = /^Replying to ([^:\n]{1,48}):\s+([\s\S]+)$/.exec(rawQuote);
  if (match) {
    return {
      author: match[1].trim(),
      quote: match[2].trim(),
      body,
    };
  }
  return {
    quote: rawQuote,
    body,
  };
}
