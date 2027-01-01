/**
 * A comment pinned on a page of the person's own, served on this computer.
 * What main reads at the spot they clicked, and the words sent with it. The
 * page's text and errors are the page's, not the person's, and the note says so.
 */

export interface PinPoint {
  /** Where in the page's view, 0 to 1 from its left and top: true at any canvas or page zoom. */
  fx: number;
  fy: number;
}

export interface PinElement {
  selector: string;
  role: string;
  /** Its own words. Never what someone typed into a field. */
  text: string;
  /** In the page's CSS pixels, from the top left of its view. */
  box: { x: number; y: number; width: number; height: number };
}

export interface PinContext {
  /** The page's address, without its query. */
  url: string;
  element: PinElement | null;
  errors: string[];
  /** A PNG of the part around the spot; null when it couldn't be taken. */
  picture: Uint8Array | null;
}

export type PinRefusal = "not_local" | "not_open" | "moved" | "signing_in" | "failed";
export type PinResult = { ok: true; context: PinContext } | { ok: false; reason: PinRefusal };

/** A page this computer serves itself: localhost, *.localhost, 127.0.0.1 or [::1]. */
export function isLocalPage(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]";
}

export function readPinPoint(value: unknown): PinPoint | null {
  const p = value as Partial<PinPoint> | null;
  const ok = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
  return p && typeof p === "object" && ok(p.fx) && ok(p.fy) ? { fx: p.fx, fy: p.fy } : null;
}

/** The spot, from a click and the page's box on screen: both are scaled alike by the canvas, so the scale drops out. */
export function pinPointAt(click: { x: number; y: number }, box: { left: number; top: number; width: number; height: number }): PinPoint | null {
  if (!(box.width > 0) || !(box.height > 0)) return null;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return { fx: clamp((click.x - box.left) / box.width), fy: clamp((click.y - box.top) / box.height) };
}

/** The address as it's shown and sent: no name, password or query, which can carry keys; a `#/route` stays. */
export function pinAddress(url: string): string {
  try {
    const u = new URL(url);
    const route = /^#!?\//.test(u.hash) ? u.hash.split("?")[0] : "";
    return `${u.origin}${u.pathname}${route}`;
  } catch {
    return "";
  }
}

export interface PinWords {
  heading: string;
  page: string;
  element: string;
  text: string;
  place: (box: PinElement["box"]) => string;
  openedBy: (name: string) => string;
  errors: string;
  fromPage: string;
}

/** The message, as it lands in the chat box: the person's words first. */
export function pinNote(w: PinWords, comment: string, c: PinContext, openedBy?: string): string {
  const quoted = (s: string) => s.replace(/`/g, "'").replace(/\s+/g, " ").trim();
  return [
    comment.trim(),
    "",
    w.heading,
    `${w.page}: ${c.url}`,
    ...(c.element
      ? [
          `${w.element}: \`${quoted(c.element.selector)}\` (${quoted(c.element.role)})`,
          w.place(c.element.box),
        ]
      : []),
    ...(openedBy ? [w.openedBy(openedBy)] : []),
    ...(c.element?.text || c.errors.length
      ? [
          "",
          w.fromPage,
          ...(c.element?.text ? [`> ${w.text}: ${quoted(c.element.text)}`] : []),
          ...(c.errors.length ? [`> ${w.errors}:`, ...c.errors.map((e) => `> - ${quoted(e)}`)] : []),
        ]
      : []),
  ].join("\n");
}
