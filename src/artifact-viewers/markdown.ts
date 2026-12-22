import { el, fetchText, fileUrl, rebaseLinks, root, run } from "./common";
import { enhanceRenderedMarkdown, renderMarkdown } from "./markdown-render";

function slugifyHeading(text: string, used: Set<string>): string {
  const base =
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "section";
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  used.add(id);
  return id;
}

run(async (cfg) => {
  const source = await fetchText(fileUrl(cfg, cfg.entry));
  const article = el("article", "fv-doc");
  article.innerHTML = renderMarkdown(source);
  rebaseLinks(article, cfg);
  enhanceRenderedMarkdown(article);

  const usedIds = new Set<string>();
  const headings = Array.from(article.querySelectorAll<HTMLHeadingElement>("h2, h3")).map((h) => {
    const text = (h.textContent || "").trim();
    const id = h.id || slugifyHeading(text, usedIds);
    h.id = id;
    return { id, text, level: h.tagName === "H3" ? 3 : 2, node: h };
  });

  const page = el("main", "fv-doc-page");
  if (headings.length >= 3) {
    const layout = el("div", "fv-doc-layout");
    const toc = el("aside", "fv-toc");
    toc.setAttribute("aria-label", "On this page");
    const tocTitle = el("div", "fv-toc-title", "On this page");
    const list = el("nav", "fv-toc-list");
    const links = headings.map((h) => {
      const a = el("a", h.level === 3 ? "fv-toc-link sub" : "fv-toc-link", h.text);
      a.href = `#${h.id}`;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        h.node.scrollIntoView({ behavior: "smooth", block: "start" });
        history.replaceState(null, "", `#${h.id}`);
      });
      list.append(a);
      return { id: h.id, a };
    });
    toc.append(tocTitle, list);
    layout.append(article, toc);
    page.append(layout);

    if ("IntersectionObserver" in window) {
      const setCurrent = (id: string) => {
        for (const item of links) {
          if (item.id === id) item.a.setAttribute("aria-current", "true");
          else item.a.removeAttribute("aria-current");
        }
      };
      setCurrent(headings[0].id);
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) setCurrent(entry.target.id);
          }
        },
        { rootMargin: "-15% 0px -70% 0px" },
      );
      headings.forEach((h) => io.observe(h.node));
    }
  } else {
    page.append(article);
  }

  root().replaceChildren(page);
});
