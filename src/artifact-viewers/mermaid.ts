import mermaid from "mermaid";
import { el, fetchText, fileUrl, root, run } from "./common";

/** `diagram.mmd`: Mermaid, strict (no script, no HTML labels), themed with the app. */
run(async (cfg) => {
  const source = await fetchText(fileUrl(cfg, cfg.entry));
  const dark = cfg.theme === "dark";
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    fontFamily: "-apple-system, BlinkMacSystemFont, Inter, sans-serif",
    themeVariables: dark
      ? { background: "#1a1918", primaryColor: "#2a2928", primaryTextColor: "#e4e2df", primaryBorderColor: "#e0b75b", lineColor: "#918e89", secondaryColor: "#222120", tertiaryColor: "#222120", noteBkgColor: "#2a2928", noteTextColor: "#e4e2df" }
      : { background: "#ffffff", primaryColor: "#f4f1ea", primaryTextColor: "#1d1c1a", primaryBorderColor: "#b8902f", lineColor: "#6b6862", secondaryColor: "#faf8f4", tertiaryColor: "#faf8f4" },
  });
  const { svg } = await mermaid.render("fv-diagram", source);
  const page = el("main", "fv-diagram-page");
  page.innerHTML = svg;
  root().replaceChildren(page);
});
