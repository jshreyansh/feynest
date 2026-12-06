/* Small helpers shared by the three mockups: icons (Lucide shapes, as Feynest's rail uses), escaping,
   the rail, and a toast with Undo. */
window.UI = (() => {
  const P = {
    brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M12 18V5"/>',
    nav: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    tasks: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 9h8M8 13h5"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    canvas: '<rect x="2.5" y="4" width="8" height="6" rx="1.5"/><rect x="13.5" y="8" width="8" height="10" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/>',
    settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    desk: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
    folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.6 3.9A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    branch: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3-11 6"/>',
    terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
    sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
    quote: '<path d="M3 21c3 0 7-1 7-8V5H3v8h4M14 21c3 0 7-1 7-8V5h-7v8h4"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
    play: '<path d="m6 4 14 8-14 8Z"/>',
    flask: '<path d="M9 3h6M10 3v6L4 19a1.5 1.5 0 0 0 1.3 2h13.4A1.5 1.5 0 0 0 20 19l-6-10V3"/>',
    arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    layers: '<path d="m12 2 10 5-10 5L2 7Z"/><path d="m2 12 10 5 10-5M2 17l10 5 10-5"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  };
  const icon = (n, cls = "i") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[n] || ""}</svg>`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const SCOPE_ICON = { you: "user", workdesk: "desk", folder: "folder", worktree: "branch" };

  function rail(memoryDot = true) {
    return `<nav class="rail" aria-label="Feynest">
      <button title="Navigator">${icon("nav")}</button>
      <button title="Manager chat">${icon("chat")}</button>
      <hr>
      <button title="Tasks">${icon("tasks")}</button>
      <button class="on" title="Memory" aria-current="page">${icon("brain")}${memoryDot ? '<span class="dot"></span>' : ""}</button>
      <button title="Activity">${icon("activity")}</button>
      <span class="gap"></span>
      <button title="Canvas">${icon("canvas")}</button>
      <button title="Settings">${icon("settings")}</button>
    </nav>`;
  }

  let timer;
  function toast(text, undo) {
    let el = document.getElementById("toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "toast"; el.className = "toast"; el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.innerHTML = `<span>${esc(text)}</span>${undo ? `<button class="btn small" id="toast-undo">${icon("undo")}Undo</button>` : ""}`;
    el.classList.add("show");
    if (undo) document.getElementById("toast-undo").onclick = () => { undo(); el.classList.remove("show"); };
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.remove("show"), 5200);
  }


  /* Mockup-only: how this direction answers the canvas questions A–H. Not part of the app design. */
  const Q = {
    A: "Manager chat without a task", B: "Corrections", C: "Replaced notes and search", D: "Curator agent",
    E: "Proposals", F: "Graduation", G: "SKILL.md", H: "Seed examples",
  };
  function positions(name, answers) {
    const css = `.ah-btn{position:fixed;right:16px;bottom:16px;z-index:40;height:30px;padding:0 12px;border-radius:15px;border:1px dashed #6a6661;background:#262523;color:var(--text-secondary);font-size:12px}
.ah-btn:hover{color:var(--text-primary);border-color:#8a8680}
.ah{position:fixed;right:16px;bottom:56px;z-index:41;width:520px;max-height:calc(100vh - 90px);overflow-y:auto;background:#262523;border:1px dashed #6a6661;border-radius:14px;padding:14px 16px 6px;box-shadow:var(--chrome-shadow);display:none}
.ah.open{display:block}.ah h2{margin:0 0 2px;font-size:13px;font-weight:600}.ah>p{margin:0 0 10px;font-size:11px;color:var(--text-muted)}
.ah dl{margin:0;display:grid;grid-template-columns:22px 1fr;gap:0 8px}.ah dt{font-weight:600;color:var(--text-primary);padding:8px 0;border-top:1px solid var(--border)}
.ah dd{margin:0;padding:8px 0;border-top:1px solid var(--border);font-size:12px;line-height:1.5;color:var(--text-secondary)}.ah dd b{display:block;color:var(--text-primary);font-weight:500}`;
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    const btn = document.createElement("button"); btn.className = "ah-btn"; btn.textContent = "A–H answers";
    const pan = document.createElement("aside"); pan.className = "ah"; pan.setAttribute("aria-label", "Answers to the canvas questions");
    pan.innerHTML = `<h2>${esc(name)}: answers to the canvas questions</h2><p>Notes on this mockup, not part of the design.</p><dl>${Object.keys(Q).map((k) => `<dt>${k}</dt><dd><b>${esc(Q[k])}</b>${esc(answers[k])}</dd>`).join("")}</dl>`;
    btn.onclick = () => pan.classList.toggle("open");
    document.body.append(btn, pan);
    if (new URLSearchParams(location.search).get("ah") !== null) pan.classList.add("open");
  }

  return { icon, esc, rail, toast, SCOPE_ICON, positions };
})();
