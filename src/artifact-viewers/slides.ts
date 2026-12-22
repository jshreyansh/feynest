import { el, fetchText, fileUrl, rebaseLinks, root, run } from "./common";
import { enhanceRenderedMarkdown, renderMarkdown } from "./markdown-render";

/**
 * `slides.md`: Markdown slides split on a line of `---`.
 * 16:9 stage scaled to fit; arrows/space/click navigate; F presents full screen;
 * G toggles the slide overview grid; S toggles speaker notes (`<!-- notes: ... -->`);
 * `#3` or `#state=slide-3` opens slide 3.
 */

interface ParsedSlide {
  markdown: string;
  notes: string;
  title: string;
}

function extractSlide(raw: string, index: number): ParsedSlide {
  const noteParts: string[] = [];
  const cleaned = raw
    .replace(/<!--\s*notes?\s*:?\s*([\s\S]*?)-->/gi, (_m, body: string) => {
      const trimmed = body.trim();
      if (trimmed) noteParts.push(trimmed);
      return "";
    })
    .trim();
  const headingMatch = cleaned.match(/^#{1,3}\s+(.+)$/m);
  const title = headingMatch ? headingMatch[1].trim() : `Slide ${index + 1}`;
  return { markdown: cleaned, notes: noteParts.join("\n\n"), title };
}

run(async (cfg) => {
  const source = await fetchText(fileUrl(cfg, cfg.entry));
  const rawParts = source
    .replace(/\r\n/g, "\n")
    .split(/\n-{3,}\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!rawParts.length) throw new Error("slides.md has no slides");

  const parsed = rawParts.map((md, i) => extractSlide(md, i));
  const hasAnyNotes = parsed.some((s) => s.notes.length > 0);

  const stage = el("div", "fv-stage");
  const deck = el("div", "fv-deck");
  const slides = parsed.map((item, i) => {
    const slide = el("section", "fv-slide");
    slide.innerHTML = renderMarkdown(item.markdown);
    rebaseLinks(slide, cfg);
    enhanceRenderedMarkdown(slide);
    const kids = [...slide.children];
    if (kids.length <= 2 && kids[0]?.tagName.match(/^H[12]$/)) slide.classList.add("fv-title-slide");
    slide.dataset.n = `${i + 1} / ${parsed.length}`;
    deck.append(slide);
    return slide;
  });

  // Speaker notes drawer (hidden unless toggled)
  const notesPanel = el("aside", "fv-notes");
  notesPanel.hidden = true;
  const notesHeader = el("div", "fv-notes-head", "Speaker notes");
  const notesBody = el("div", "fv-notes-body");
  notesPanel.append(notesHeader, notesBody);

  // Slide overview grid (hidden unless toggled)
  const gridOverlay = el("div", "fv-slide-grid");
  gridOverlay.hidden = true;
  gridOverlay.setAttribute("role", "dialog");
  gridOverlay.setAttribute("aria-label", "Slide overview");
  const gridInner = el("div", "fv-slide-grid-inner");
  gridOverlay.append(gridInner);

  const bar = el("div", "fv-slidebar");
  const prev = el("button", "fv-btn", "‹");
  const count = el("span", "fv-count");
  const next = el("button", "fv-btn", "›");
  const gridBtn = el("button", "fv-btn", "Overview");
  const notesBtn = el("button", "fv-btn", "Notes");
  const full = el("button", "fv-btn", "Present");
  prev.title = "Previous (←)";
  next.title = "Next (→)";
  gridBtn.title = "Slide overview (G)";
  notesBtn.title = "Speaker notes (S)";
  full.title = "Full screen (F)";
  notesBtn.hidden = !hasAnyNotes;

  bar.append(prev, count, next, gridBtn, notesBtn, full);
  stage.append(deck);
  root().replaceChildren(stage, notesPanel, gridOverlay, bar);

  let at = 0;
  let notesOpen = false;
  let gridOpen = false;

  const parseHashIndex = (): number => {
    const h = location.hash || "";
    const stateMatch = h.match(/state=slide-(\d+)/i);
    if (stateMatch) return Number(stateMatch[1]) - 1;
    const numMatch = h.match(/^#(\d+)$/);
    if (numMatch) return Number(numMatch[1]) - 1;
    return 0;
  };

  const renderGridCards = () => {
    gridInner.replaceChildren(
      ...parsed.map((item, i) => {
        const card = el("button", i === at ? "fv-grid-card active" : "fv-grid-card");
        const num = el("span", "fv-grid-num", String(i + 1));
        const ttl = el("strong", "fv-grid-title", item.title);
        const excerptText = item.markdown.replace(/^#+\s+.+$/gm, "").replace(/[#*_`>-]/g, " ").trim().slice(0, 90);
        const ex = el("span", "fv-grid-excerpt", excerptText || (item.notes ? "Has speaker notes" : "Title slide"));
        card.append(num, ttl, ex);
        card.onclick = () => {
          gridOpen = false;
          gridOverlay.hidden = true;
          gridBtn.setAttribute("aria-pressed", "false");
          show(i);
        };
        return card;
      }),
    );
  };

  const show = (n: number) => {
    at = Math.min(Math.max(n, 0), slides.length - 1);
    slides.forEach((s, i) => s.classList.toggle("on", i === at));
    count.textContent = `${at + 1} / ${slides.length}`;
    prev.disabled = at === 0;
    next.disabled = at === slides.length - 1;
    notesBody.textContent = parsed[at].notes || "No speaker notes for this slide.";
    history.replaceState(null, "", `#${at + 1}`);
    if (gridOpen) renderGridCards();
  };

  const fit = () => {
    const pad = 40;
    const availW = Math.max(200, stage.clientWidth - pad);
    const availH = Math.max(120, stage.clientHeight - pad);
    const scale = Math.min(availW / 1280, availH / 720);
    deck.style.transform = `translate(-50%, -50%) scale(${scale})`;
  };

  const toggleNotes = () => {
    if (!hasAnyNotes) return;
    notesOpen = !notesOpen;
    notesPanel.hidden = !notesOpen;
    stage.classList.toggle("with-notes", notesOpen);
    notesBtn.setAttribute("aria-pressed", String(notesOpen));
    fit();
  };

  const toggleGrid = () => {
    gridOpen = !gridOpen;
    gridOverlay.hidden = !gridOpen;
    gridBtn.setAttribute("aria-pressed", String(gridOpen));
    if (gridOpen) renderGridCards();
  };

  // Register representative slides for boot.js / check_artifact state verification
  const win = window as Window & {
    __feynestStates?: Array<{ id: string; activate: () => void }>;
  };
  win.__feynestStates = parsed.slice(0, 4).map((_, i) => ({
    id: `slide-${i + 1}`,
    activate: () => {
      gridOpen = false;
      gridOverlay.hidden = true;
      show(i);
    },
  }));

  prev.onclick = () => show(at - 1);
  next.onclick = () => show(at + 1);
  gridBtn.onclick = toggleGrid;
  notesBtn.onclick = toggleNotes;
  full.onclick = () =>
    (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});

  deck.onclick = (e) => {
    if ((e.target as HTMLElement).closest("a, video, button")) return;
    show(e.clientX < window.innerWidth / 3 ? at - 1 : at + 1);
  };

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && gridOpen) {
      toggleGrid();
      e.preventDefault();
      return;
    }
    if (e.key === "g" || e.key === "G") {
      toggleGrid();
      e.preventDefault();
      return;
    }
    if ((e.key === "s" || e.key === "S") && hasAnyNotes) {
      toggleNotes();
      e.preventDefault();
      return;
    }
    if (gridOpen) return;
    if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") show(at + 1);
    else if (e.key === "ArrowLeft" || e.key === "PageUp") show(at - 1);
    else if (e.key === "Home") show(0);
    else if (e.key === "End") show(slides.length - 1);
    else if (e.key === "f" || e.key === "F") full.click();
    else return;
    e.preventDefault();
  });

  new ResizeObserver(fit).observe(stage);
  at = parseHashIndex();
  fit();
  show(at);
});
