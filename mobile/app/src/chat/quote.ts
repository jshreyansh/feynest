/**
 * Replying to part of a message. The composer keeps the quote beside the
 * draft and only joins them on Send, as Markdown the agent reads natively
 * (`> quoted` lines, a blank line, then the person's own words).
 */

/** Joins a quote and a draft. The quote gives way first if both can't fit in `limit`. */
export function withQuote(quote: string | null, text: string, limit: number): string {
  const words = text.trim();
  const source = quote?.trim();
  if (!source) return words;
  const block = (s: string) =>
    s
      .split("\n")
      .map((line) => (line.trim() ? `> ${line}` : ">"))
      .join("\n");
  const tail = words ? `\n\n${words}` : "";
  const full = block(source);
  const room = limit - tail.length;
  if (full.length <= room) return `${full}${tail}`;
  if (room < 8) return words;
  return `${full.slice(0, room - 1).replace(/\s+$/, "")}…${tail}`;
}

/** Splits a sent message back into its leading quote and the words under it. */
export function splitQuote(raw: string): { quote: string | null; text: string } {
  const lines = raw.split("\n");
  let i = 0;
  while (i < lines.length && lines[i].startsWith(">")) i++;
  if (i === 0) return { quote: null, text: raw };
  const text = lines.slice(i).join("\n").trim();
  const quote = lines
    .slice(0, i)
    .map((line) => line.replace(/^>\s?/, ""))
    .join("\n")
    .trim();
  // Someone who only typed `>` lines meant them as their message.
  if (!quote || !text) return { quote: null, text: raw };
  return { quote, text };
}
