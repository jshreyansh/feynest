/**
 * What every built-in viewer shares (docs/architecture/artifacts.md, piece
 * 10). A viewer runs inside an artifact's sandboxed page, on that artifact's
 * own origin: it reads the settings main wrote into the page, fetches the
 * entry from the same origin, and draws it. Nothing here can reach past the
 * artifact; main's request filter sees to that.
 */

export interface ViewerConfig {
  viewer: string;
  entry: string;
  /** "" for the live folder, ".versions/<n>/" for a kept version. */
  root: string;
  title: string;
  kind: string;
  theme: "dark" | "light";
}

export function config(): ViewerConfig {
  const el = document.getElementById("feynest-viewer-config");
  return JSON.parse(el?.textContent || "{}") as ViewerConfig;
}

/** The address of a file of the artifact, relative to its root (live or kept version). */
export function fileUrl(cfg: ViewerConfig, rel: string): string {
  return "/" + (cfg.root + rel).split("/").map(encodeURIComponent).join("/");
}

/** The folder the entry is in, for relative paths inside it. */
export function entryBase(cfg: ViewerConfig): string {
  const i = cfg.entry.lastIndexOf("/");
  return i < 0 ? "" : cfg.entry.slice(0, i + 1);
}

export async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${decodeURIComponent(url)} couldn't be read (${res.status})`);
  return res.text();
}

export function root(): HTMLElement {
  return document.getElementById("feynest-viewer-root")!;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** A viewer that couldn't draw says so in the page, plainly. */
export function showError(err: unknown): void {
  const box = el("div", "fv-error");
  box.append(el("strong", undefined, "This artifact couldn't be shown"), el("p", undefined, err instanceof Error ? err.message : String(err)));
  root().replaceChildren(box);
  document.documentElement.dataset.ready = "error";
}

/** Marks the page drawn: the thumbnail capture and the live check wait for it. */
export function ready(): void {
  document.documentElement.dataset.ready = "1";
}

export function run(main: (cfg: ViewerConfig) => Promise<void>): void {
  const cfg = config();
  document.title = cfg.title || document.title;
  main(cfg).then(ready, showError);
}

/** Relative image and link paths in rendered Markdown, made the artifact's own. */
export function rebaseLinks(container: HTMLElement, cfg: ViewerConfig): void {
  const base = entryBase(cfg);
  const fix = (value: string | null) => {
    if (!value || /^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(value)) return value;
    return fileUrl(cfg, base + value);
  };
  container.querySelectorAll<HTMLImageElement | HTMLVideoElement | HTMLSourceElement>("img[src], video[src], source[src]").forEach((n) => {
    const v = fix(n.getAttribute("src"));
    if (v) n.setAttribute("src", v);
  });
  container.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
    const v = fix(a.getAttribute("href"));
    if (v) a.setAttribute("href", v);
    if (/^https?:/i.test(a.href)) a.target = "_blank";
  });
}
