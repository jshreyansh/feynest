import { el, fetchText, fileUrl, rebaseLinks, root, run } from "./common";
import { renderMarkdown } from "./markdown-render";

run(async (cfg) => {
  const source = await fetchText(fileUrl(cfg, cfg.entry));
  const article = el("article", "fv-doc");
  article.innerHTML = renderMarkdown(source);
  rebaseLinks(article, cfg);
  const page = el("main", "fv-doc-page");
  page.append(article);
  root().replaceChildren(page);
});
