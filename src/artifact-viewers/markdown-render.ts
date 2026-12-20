import { marked } from "marked";
import DOMPurify from "dompurify";

/** Markdown to safe HTML: no script, no handlers, whatever the file says. */
export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false, gfm: true }) as string;
  return DOMPurify.sanitize(html, { ADD_TAGS: ["video", "source"], ADD_ATTR: ["controls", "autoplay", "muted", "loop", "playsinline", "poster"] });
}
