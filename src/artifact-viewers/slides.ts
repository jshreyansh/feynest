import { el, fetchText, fileUrl, rebaseLinks, root, run } from "./common";
import { renderMarkdown } from "./markdown-render";

/**
 * `slides.md`: Markdown slides split on a line of `---`. 16:9, scaled to
 * fit; arrows, space and clicks move; F presents full screen. `#3` in the
 * address opens slide 3.
 */
run(async (cfg) => {
  const source = await fetchText(fileUrl(cfg, cfg.entry));
  const parts = source
    .replace(/\r\n/g, "\n")
    .split(/\n-{3,}\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) throw new Error("slides.md has no slides");

  const stage = el("div", "fv-stage");
  const deck = el("div", "fv-deck");
  const slides = parts.map((md, i) => {
    const slide = el("section", "fv-slide");
    slide.innerHTML = renderMarkdown(md);
    rebaseLinks(slide, cfg);
    // A slide that is only a heading (and maybe a line) is a title slide.
    const kids = [...slide.children];
    if (kids.length <= 2 && kids[0]?.tagName.match(/^H[12]$/)) slide.classList.add("fv-title-slide");
    slide.dataset.n = String(i + 1);
    deck.append(slide);
    return slide;
  });
  const bar = el("div", "fv-slidebar");
  const prev = el("button", "fv-btn", "‹");
  const count = el("span", "fv-count");
  const next = el("button", "fv-btn", "›");
  const full = el("button", "fv-btn", "Present");
  prev.title = "Previous (←)";
  next.title = "Next (→)";
  full.title = "Full screen (F)";
  bar.append(prev, count, next, full);
  stage.append(deck);
  root().replaceChildren(stage, bar);

  let at = Math.min(Math.max(Number(location.hash.slice(1)) - 1 || 0, 0), slides.length - 1);
  const show = (n: number) => {
    at = Math.min(Math.max(n, 0), slides.length - 1);
    slides.forEach((s, i) => s.classList.toggle("on", i === at));
    count.textContent = `${at + 1} / ${slides.length}`;
    prev.disabled = at === 0;
    next.disabled = at === slides.length - 1;
    history.replaceState(null, "", `#${at + 1}`);
  };
  const fit = () => {
    const scale = Math.min(stage.clientWidth / 1280, stage.clientHeight / 720);
    deck.style.transform = `translate(-50%, -50%) scale(${scale})`;
  };
  prev.onclick = () => show(at - 1);
  next.onclick = () => show(at + 1);
  full.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  deck.onclick = (e) => {
    if ((e.target as HTMLElement).closest("a, video, button")) return;
    show(e.clientX < window.innerWidth / 3 ? at - 1 : at + 1);
  };
  window.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") show(at + 1);
    else if (e.key === "ArrowLeft" || e.key === "PageUp") show(at - 1);
    else if (e.key === "Home") show(0);
    else if (e.key === "End") show(slides.length - 1);
    else if (e.key === "f" || e.key === "F") full.click();
    else return;
    e.preventDefault();
  });
  new ResizeObserver(fit).observe(stage);
  fit();
  show(at);
});
