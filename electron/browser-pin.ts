import type { NativeImage, WebContents } from "electron";
import { isLocalPage, pinAddress, type PinContext, type PinElement, type PinPoint, type PinResult } from "../shared/browser-pin";
import { hideSecrets } from "../shared/secret-scan";

/**
 * What's at the spot the person clicked on a page of their own
 * (shared/browser-pin.ts). The window sends only a tile and a point; the code
 * run in the page is fixed here, in a world of its own, and the address is
 * checked before and after, so a page that left this computer gives nothing.
 */

const ERRORS_KEPT = 20;
const ERROR_CHARS = 400;
const WORLD = 915;
/** The picture's size around the spot, in the page's view pixels. */
const CROP = { width: 720, height: 480 };

const masked = (text: string) => hideSecrets("page.txt", text);

type Logged = { level?: unknown; message?: unknown; sourceId?: unknown; lineNumber?: unknown };
/** The events this needs of a page; an Electron WebContents in the app. */
export interface ErrorPage {
  on(event: string, listener: (...args: never[]) => void): unknown;
  getURL(): string;
}

/** The errors each local page logged since it loaded, the newest few, by page. */
export class PageErrors {
  private readonly byPage = new WeakMap<object, string[]>();

  watch(page: ErrorPage): void {
    if (this.byPage.has(page)) return;
    this.byPage.set(page, []);
    page.on("did-navigate", (() => this.byPage.set(page, [])) as never);
    page.on("console-message", ((e: Logged) => {
      if (e.level !== "error" || typeof e.message !== "string" || !isLocalPage(page.getURL())) return;
      const file = typeof e.sourceId === "string" && /^https?:/.test(e.sourceId) ? pinAddress(e.sourceId) : "";
      const where = file ? ` (${file}${typeof e.lineNumber === "number" && e.lineNumber > 0 ? `:${e.lineNumber}` : ""})` : "";
      // Masked whole, then cut, so no half of a key gets through.
      const line = masked(e.message).replace(/\s+/g, " ").trim().slice(0, ERROR_CHARS) + where;
      const list = this.byPage.get(page)!;
      if (list[list.length - 1] !== line) this.byPage.set(page, [...list, line].slice(-ERRORS_KEPT));
    }) as never);
  }

  of(page: object): string[] {
    return [...(this.byPage.get(page) ?? [])];
  }
}

interface Seen {
  element: PinElement | null;
  /** What to cover in the picture, each 0 to 1 of the view. */
  cover: { x: number; y: number; width: number; height: number }[];
}

/**
 * Run in the page's isolated world: it shares the page's elements, not its code.
 * Kept as text, since a build tool could add helpers the page doesn't have to a function.
 */
const SPOT_JS = String.raw`function spot(fx, fy) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const PRIVATE = 'input[type="password"],input[autocomplete*="password"],input[autocomplete="one-time-code"],input[autocomplete^="cc-"],input[name*="password" i],input[id*="password" i]';
    const cover = [];
    const add = (r, ox, oy) => {
      if (r.width > 0 && r.height > 0) cover.push({ x: (r.left + ox) / vw, y: (r.top + oy) / vh, width: r.width / vw, height: r.height / vh });
    };
    const scan = (root, ox, oy) => {
      root.querySelectorAll(PRIVATE).forEach((el) => add(el.getBoundingClientRect(), ox, oy));
      root.querySelectorAll("*").forEach((el) => {
        if (el.shadowRoot) scan(el.shadowRoot, ox, oy);
        if (el.tagName !== "IFRAME") return;
        const r = el.getBoundingClientRect();
        let inner = null;
        try {
          inner = el.contentDocument;
        } catch {
          inner = null;
        }
        // Another site's frame can't be looked into, so all of it is covered.
        if (inner) scan(inner, ox + r.left + el.clientLeft, oy + r.top + el.clientTop);
        else add(r, ox, oy);
      });
    };
    scan(document, 0, 0);

    const x = Math.min(vw - 1, fx * vw), y = Math.min(vh - 1, fy * vh);
    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) {
      const deeper = el.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === el) break;
      el = deeper;
    }
    if (!el) return { element: null, cover };

    const within = (node) => {
      const root = node.getRootNode();
      const only = (s) => {
        try {
          return root.querySelectorAll(s).length === 1;
        } catch {
          return false;
        }
      };
      const parts = [];
      for (let n = node; n && parts.length < 6; n = n.parentElement) {
        const tag = n.tagName.toLowerCase();
        const testId = n.getAttribute("data-testid");
        let part = tag;
        if (n.id && n.id.length < 80 && only("#" + CSS.escape(n.id))) part = "#" + CSS.escape(n.id);
        else if (testId && testId.length < 80) part = tag + '[data-testid="' + CSS.escape(testId) + '"]';
        else if (n.parentElement) {
          const same = Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName);
          if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(n) + 1) + ")";
        }
        parts.unshift(part);
        if (only(parts.join(" > "))) break;
      }
      const own = parts.join(" > ");
      const host = root.host;
      return host ? within(host) + " >>> " + own : own;
    };

    const words = [];
    let length = 0;
    const walk = (node) => {
      if (length > 400) return;
      if (node.nodeType === 3) {
        const s = (node.textContent ?? "").replace(/\s+/g, " ").trim();
        if (s) {
          words.push(s);
          length += s.length;
        }
        return;
      }
      if (node.nodeType !== 1) return;
      const e = node;
      // What someone typed or chose is theirs: never read.
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|SELECT|INPUT|TEMPLATE)$/.test(e.tagName) || e.isContentEditable) return;
      e.childNodes.forEach(walk);
    };
    const label = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("alt") || el.getAttribute("title") || "";
    walk(el);
    const r = el.getBoundingClientRect();
    return {
      element: {
        selector: within(el).slice(0, 400),
        role: (el.getAttribute("role") || el.tagName.toLowerCase()).slice(0, 40),
        text: (words.join(" ") || label).slice(0, 2000),
        box: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      },
      cover,
    };
  }`;

export function readSpotJs(p: PinPoint): string {
  return `(${SPOT_JS})(${Number(p.fx)}, ${Number(p.fy)})`;
}

type Box = { x: number; y: number; width: number; height: number };

/** Around the spot, inside the picture. */
export function cropAround(p: PinPoint, size: { width: number; height: number }): Box {
  const width = Math.min(CROP.width, size.width);
  const height = Math.min(CROP.height, size.height);
  const at = (f: number, full: number, part: number) => Math.round(Math.min(full - part, Math.max(0, f * full - part / 2)));
  return { x: at(p.fx, size.width, width), y: at(p.fy, size.height, height), width, height };
}

/** Paints over what must not be seen, in a picture's own pixels (4 bytes each), a little wider than it is. */
export function coverPixels(pixels: Uint8Array, size: { width: number; height: number }, part: { full: { width: number; height: number }; crop: Box }, cover: readonly Box[]): void {
  const sx = size.width / part.crop.width;
  const sy = size.height / part.crop.height;
  for (const c of cover) {
    const left = Math.max(0, Math.floor((c.x * part.full.width - part.crop.x - 4) * sx));
    const right = Math.min(size.width, Math.ceil(((c.x + c.width) * part.full.width - part.crop.x + 4) * sx));
    const top = Math.max(0, Math.floor((c.y * part.full.height - part.crop.y - 4) * sy));
    const bottom = Math.min(size.height, Math.ceil(((c.y + c.height) * part.full.height - part.crop.y + 4) * sy));
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const i = (y * size.width + x) * 4;
        pixels[i] = pixels[i + 1] = pixels[i + 2] = 40;
        pixels[i + 3] = 255;
      }
    }
  }
}

/** A page that sets no background comes out see-through: it gets the white the person sees, so dark text stays readable. */
export function onWhite(pixels: Uint8Array): void {
  for (let i = 0; i < pixels.length; i += 4) {
    const clear = 255 - pixels[i + 3];
    if (clear === 0) continue;
    // Colours come already multiplied by how solid they are.
    for (let c = i; c < i + 3; c += 1) pixels[c] = Math.min(255, pixels[c] + clear);
    pixels[i + 3] = 255;
  }
}

function pictureOf(shot: Pick<NativeImage, "getSize" | "crop">, p: PinPoint, cover: readonly Box[], toPng: PinDeps["toPng"]): Uint8Array | null {
  const full = shot.getSize();
  if (full.width < 4 || full.height < 4) return null;
  const crop = cropAround(p, full);
  const part = shot.crop(crop);
  const bitmap = part.toBitmap();
  // The picture's real pixels: twice its size on a Retina screen.
  const scale = Math.sqrt(bitmap.length / 4 / (crop.width * crop.height));
  const size = { width: Math.round(crop.width * scale), height: Math.round(crop.height * scale) };
  if (size.width * size.height * 4 !== bitmap.length) return null;
  onWhite(bitmap);
  coverPixels(bitmap, size, { full, crop }, cover);
  return new Uint8Array(toPng(bitmap, size));
}

/** The page as this uses it. */
export type PinPage = Pick<WebContents, "getURL" | "isDestroyed" | "executeJavaScriptInIsolatedWorld" | "capturePage" | "on" | "off">;

export interface PinDeps {
  errors: PageErrors;
  /** A sign-in Feynest is filling on any tile: nothing is read then. */
  signingIn: () => boolean;
  /** Changes when one starts, so one that came and went is noticed. */
  signInCount: () => number;
  toPng: (pixels: Buffer, size: { width: number; height: number }) => Uint8Array;
}

const within = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The page didn't answer")), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

export async function pinContext(page: PinPage | null, point: PinPoint, deps: PinDeps): Promise<PinResult> {
  if (!page || page.isDestroyed()) return { ok: false, reason: "not_open" };
  const url = page.getURL();
  if (!isLocalPage(url)) return { ok: false, reason: "not_local" };
  const count = deps.signInCount();
  if (deps.signingIn()) return { ok: false, reason: "signing_in" };
  let left = false;
  const onLeave = () => {
    left = true;
  };
  page.on("did-navigate", onLeave);
  const moved = () => left || page.isDestroyed() || page.getURL() !== url;
  const look = () => within(page.executeJavaScriptInIsolatedWorld(WORLD, [{ code: readSpotJs(point) }]) as Promise<Seen>, 5_000);
  try {
    const before = await look();
    const shot = await within(page.capturePage(), 5_000).catch(() => null);
    // Looked at again, so a field that moved while the picture was taken is covered in both places.
    const after = shot ? await look() : before;
    if (moved()) return { ok: false, reason: "moved" };
    if (deps.signingIn() || deps.signInCount() !== count) return { ok: false, reason: "signing_in" };
    const e = before.element;
    const context: PinContext = {
      url: masked(pinAddress(url)),
      element: e && { ...e, selector: masked(e.selector), text: masked(e.text).slice(0, 300) },
      errors: deps.errors.of(page),
      picture: shot ? pictureOf(shot, point, [...before.cover, ...after.cover], deps.toPng) : null,
    };
    return { ok: true, context };
  } catch {
    return { ok: false, reason: moved() ? "moved" : "failed" };
  } finally {
    page.off("did-navigate", onLeave);
  }
}
