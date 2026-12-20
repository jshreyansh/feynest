import "./hoverLabel.css";

/**
 * Names on hover for icon-only buttons (the rail and the folder strip carry
 * no text labels). A container opts in with `data-pb-tips="right"` or
 * `data-pb-tips="bottom"`; any button inside it shows its aria-label (or
 * title) in one shared label beside it. The first hover waits a moment;
 * moving along to the next button shows it at once, like the prototype.
 *
 * One label element and a few delegated listeners per document, no per-button
 * work. The button's own title is held back while it's hovered so the slow
 * system tooltip doesn't appear on top.
 */
const BUTTON = 'button, a, [role="button"]';
const FIRST_DELAY = 350;
const GLIDE_WINDOW = 800;

export function ensureHoverLabels(doc: Document): void {
  const win = doc.defaultView;
  if (!win || doc.getElementById("pb-tip")) return;
  const tip = doc.createElement("div");
  tip.id = "pb-tip";
  tip.setAttribute("role", "presentation");
  tip.setAttribute("aria-hidden", "true");
  doc.body.appendChild(tip);

  let current: HTMLElement | null = null;
  let timer = 0;
  let lastHide = 0;

  const targetOf = (node: EventTarget | null): { button: HTMLElement; side: string } | null => {
    const button = (node as Element | null)?.closest?.(BUTTON) as HTMLElement | null;
    if (!button) return null;
    const zone = button.closest("[data-pb-tips]") as HTMLElement | null;
    if (!zone) return null;
    return { button, side: zone.dataset.pbTips === "bottom" ? "bottom" : "right" };
  };

  const holdTitle = (button: HTMLElement) => {
    const title = button.getAttribute("title");
    if (title) {
      button.dataset.pbTitle = title;
      button.removeAttribute("title");
    }
  };
  const giveTitleBack = (button: HTMLElement) => {
    const title = button.dataset.pbTitle;
    delete button.dataset.pbTitle;
    // React may have set a newer title meanwhile; keep that one.
    if (title && !button.hasAttribute("title")) button.setAttribute("title", title);
  };
  const labelOf = (button: HTMLElement) =>
    (button.getAttribute("aria-label") || button.dataset.pbTitle || "").trim();

  const show = (button: HTMLElement, side: string) => {
    const text = labelOf(button);
    if (!text || !button.isConnected) return;
    tip.textContent = text;
    tip.dataset.side = side;
    const r = button.getBoundingClientRect();
    const vw = win.innerWidth;
    if (side === "bottom") {
      const half = tip.offsetWidth / 2;
      const x = Math.min(Math.max(r.left + r.width / 2, half + 6), vw - half - 6);
      tip.style.left = `${x}px`;
      tip.style.top = `${r.bottom + 6}px`;
    } else {
      tip.style.left = `${r.right + 8}px`;
      tip.style.top = `${r.top + r.height / 2}px`;
    }
    tip.classList.add("pb-tip-show");
  };

  const hide = () => {
    if (!current && !tip.classList.contains("pb-tip-show")) return;
    win.clearTimeout(timer);
    if (tip.classList.contains("pb-tip-show")) lastHide = Date.now();
    tip.classList.remove("pb-tip-show");
    if (current) giveTitleBack(current);
    current = null;
  };

  const enter = (button: HTMLElement, side: string) => {
    if (current === button) return;
    hide();
    if (button.matches(":disabled, [aria-disabled='true']") && !labelOf(button)) return;
    current = button;
    holdTitle(button);
    const wait = Date.now() - lastHide < GLIDE_WINDOW ? 0 : FIRST_DELAY;
    timer = win.setTimeout(() => show(button, side), wait);
  };

  doc.addEventListener("pointerover", (e) => {
    const hit = targetOf(e.target);
    if (hit) enter(hit.button, hit.side);
    else if (current) hide();
  });
  doc.addEventListener("pointerout", (e) => {
    if (!current) return;
    const to = (e as PointerEvent).relatedTarget as Node | null;
    if (!to || !current.contains(to)) hide();
  });
  doc.addEventListener("focusin", (e) => {
    const hit = targetOf(e.target);
    if (hit && hit.button.matches(":focus-visible")) enter(hit.button, hit.side);
  });
  // Only the hovered button losing focus, not focus moving elsewhere in the app.
  doc.addEventListener("focusout", (e) => { if (current && e.target === current) hide(); });
  doc.addEventListener("pointerdown", hide, { capture: true, passive: true });
  doc.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  // Hide when a scroll moves the hovered button. Chats and terminals scroll
  // on every burst of output; those mustn't take the label away.
  win.addEventListener(
    "scroll",
    (e) => {
      if (!current) return;
      const scroller = e.target;
      if (scroller === doc || (scroller instanceof Node && scroller.contains(current))) hide();
    },
    { capture: true, passive: true },
  );
  win.addEventListener("blur", () => hide());
}
