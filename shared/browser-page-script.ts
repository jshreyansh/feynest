/**
 * The helper Feynest installs in each frame of a page an agent drives, in a
 * script world of its own (CDP Page.createIsolatedWorld), so the page's own
 * scripts never see it and it never sees theirs. It reads the page as a
 * person would use it: what can be clicked, typed into or read, named the way
 * assistive technology names it, across open shadow roots, with a stable handle
 * (`ref`) for each thing so the agent can point at it.
 *
 * Kept as source text, not a function: it runs in the page, and a bundler's
 * helpers or renamed globals must not leak into it.
 */
export const PAGE_SCRIPT = String.raw`
(() => {
  if (globalThis.__feynest) return true;
  const refs = new Map();
  const ids = new WeakMap();
  let next = 1;
  let gen = 0;
  const refOf = (el) => { let r = ids.get(el); if (!r) { r = "e" + next++; ids.set(el, r); refs.set(r, new WeakRef(el)); } return r; };
  const el = (ref) => { const w = refs.get(ref); const e = w && w.deref(); return e && e.isConnected ? e : null; };

  const INTERACTIVE = new Set(["link","button","textbox","searchbox","checkbox","radio","combobox","listbox","option","slider","spinbutton","switch","tab","menuitem","menuitemcheckbox","menuitemradio","treeitem","gridcell","columnheader","rowheader"]);
  const STRUCTURE = new Set(["heading","img","dialog","alertdialog","alert","navigation","main","form","search","banner","contentinfo","complementary","region","table","row","grid","tablist","menu","menubar","toolbar","tree","list","status","iframe","canvas","progressbar","separator"]);

  function implicitRole(e) {
    const t = e.tagName;
    if (t === "A") return e.hasAttribute("href") ? "link" : null;
    if (t === "BUTTON") return "button";
    if (t === "SELECT") return e.multiple || e.size > 1 ? "listbox" : "combobox";
    if (t === "TEXTAREA") return "textbox";
    if (t === "INPUT") {
      const ty = (e.getAttribute("type") || "text").toLowerCase();
      if (ty === "hidden") return null;
      if (ty === "checkbox") return "checkbox";
      if (ty === "radio") return "radio";
      if (ty === "range") return "slider";
      if (ty === "number") return "spinbutton";
      if (ty === "search") return "searchbox";
      if (ty === "button" || ty === "submit" || ty === "reset" || ty === "image") return "button";
      if (ty === "file") return "button";
      return "textbox";
    }
    if (/^H[1-6]$/.test(t)) return "heading";
    if (t === "IMG") return e.getAttribute("alt") ? "img" : null;
    if (t === "NAV") return "navigation";
    if (t === "MAIN") return "main";
    if (t === "FORM") return "form";
    if (t === "DIALOG") return "dialog";
    if (t === "TABLE") return "table";
    if (t === "IFRAME" || t === "FRAME") return "iframe";
    if (t === "CANVAS") return "canvas";
    if (t === "SUMMARY") return "button";
    if (t === "PROGRESS") return "progressbar";
    if (t === "HR") return null;
    if (e.isContentEditable && (!e.parentElement || !e.parentElement.isContentEditable)) return "textbox";
    return null;
  }
  function role(e) {
    const r = (e.getAttribute("role") || "").trim().split(/\s+/)[0];
    if (r && r !== "none" && r !== "presentation" && r !== "generic") return r;
    return implicitRole(e);
  }
  const clean = (s, n) => { s = (s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  function textOf(e) { return clean(e.innerText !== undefined ? e.innerText : e.textContent, 200); }
  function labelText(e) {
    const by = e.getAttribute("aria-labelledby");
    if (by) {
      const root = e.getRootNode();
      const t = by.split(/\s+/).map((id) => { const x = root.getElementById ? root.getElementById(id) : document.getElementById(id); return x ? textOf(x) : ""; }).join(" ");
      if (t.trim()) return t;
    }
    const aria = e.getAttribute("aria-label");
    if (aria && aria.trim()) return aria;
    // A label's own words, not the control inside it (a <select>'s options, a field's value).
    if (e.labels && e.labels.length) return Array.from(e.labels).map((l) => { const c = l.cloneNode(true); c.querySelectorAll("input,select,textarea,button,option").forEach((x) => x.remove()); return clean(c.textContent, 200); }).join(" ");
    return "";
  }
  function name(e, r) {
    const l = labelText(e);
    if (l) return clean(l, 120);
    const t = e.tagName;
    if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT") {
      const ty = (e.getAttribute("type") || "").toLowerCase();
      if ((ty === "submit" || ty === "button" || ty === "reset") && e.value) return clean(e.value, 120);
      return clean(e.getAttribute("placeholder") || e.getAttribute("title") || e.getAttribute("name") || "", 120);
    }
    if (t === "IMG") return clean(e.getAttribute("alt") || e.getAttribute("title") || "", 120);
    if (t === "IFRAME") return clean(e.getAttribute("title") || e.getAttribute("name") || "", 120);
    if (r === "checkbox" || r === "radio" || r === "switch") return clean(textOf(e) || e.getAttribute("title") || besideText(e), 120);
    if (r === "link" || r === "button" || r === "heading" || r === "tab" || r === "menuitem" || r === "option" || r === "gridcell" || r === "columnheader" || r === "rowheader" || r === "treeitem") return clean(textOf(e) || e.getAttribute("title") || "", 120);
    return clean(e.getAttribute("title") || "", 120);
  }
  // A tick box with no label of its own, its words beside it (Google Forms' "Other:"):
  // the nearest wrapper's text, while that wrapper holds no other choice it could be about.
  const CHOICE = "input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch]";
  function besideText(e) {
    let p = e.parentElement;
    for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
      if (p.querySelectorAll(CHOICE).length > 1) return "";
      const c = p.cloneNode(true);
      c.querySelectorAll("input,select,textarea,button,option,script,style,[role=textbox],[contenteditable]").forEach((x) => x.remove());
      const t = clean(c.textContent, 200);
      if (t) return t.length <= 80 ? t : "";
    }
    return "";
  }
  function visible(e) {
    const s = getComputedStyle(e);
    if (s.display === "none" || s.visibility === "hidden" || s.visibility === "collapse") return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 || e.tagName === "INPUT" && s.opacity !== "0";
  }
  function isPassword(e) { return e.tagName === "INPUT" && (e.getAttribute("type") || "").toLowerCase() === "password" || /password|passwd|otp|one-time-code/i.test(e.getAttribute("autocomplete") || ""); }
  const CARD_AUTOCOMPLETE = /(?:^|\s)(?:section-\S+\s+)?(?:billing\s+|shipping\s+)?(?:cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year|card-number|cardnumber|cvv|cvc)(?:\s|$)/i;
  const CARD_NOT_PAYMENT = /\b(?:post\s?card|flash\s?card|business\s?card|gift\s?card\s?(?:message|note|greeting)|card\s?(?:title|heading|description|color|theme|layout|style|view|grid|list|count|size)|discard|wildcard|score\s?card|report\s?card|index\s?card|id\s?card|library\s?card|membership\s?card|loyalty\s?card)\b/i;
  const CARD_FIELD_SIGNAL = /\b(?:card\s?num(?:ber)?|credit\s?card(?:\s?num(?:ber)?)?|debit\s?card(?:\s?num(?:ber)?)?|cc\s?num(?:ber)?|cardnumber|ccnumber|cvv2?|cvc2?|csc|cvn|security\s?code|card\s?code|card\s?security|cc\s?exp(?:ir(?:y|ation))?|card\s?exp(?:ir(?:y|ation))?)\b|(?:^|[^a-z0-9])mm\s*[/\\-]\s*yy(?:yy)?(?:[^a-z0-9]|$)/i;
  const GENERIC_EXPIRY_SIGNAL = /\b(?:expir(?:y|ation)\s?(?:date|month|year)|exp\s?(?:date|month|year))\b/i;
  function normCardHint(s) {
    return (s || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function isCard(e) {
    if (!e) return false;
    const t = e.tagName;
    const ac = e.getAttribute("autocomplete") || "";
    if (t === "SELECT") return CARD_AUTOCOMPLETE.test(ac);
    if (t === "INPUT") {
      const ty = (e.getAttribute("type") || "text").toLowerCase();
      if (["hidden","checkbox","radio","button","submit","reset","image","file","range","color"].includes(ty)) return false;
    } else if (t !== "TEXTAREA" && !e.isContentEditable && (e.getAttribute("role") || "") !== "textbox") {
      return false;
    }
    if (CARD_AUTOCOMPLETE.test(ac)) return true;
    const rawHints = [
      e.getAttribute("name") || "",
      e.getAttribute("id") || "",
      e.getAttribute("placeholder") || "",
      e.getAttribute("aria-label") || "",
      e.getAttribute("data-elements-stable-field-name") || "",
      e.getAttribute("data-testid") || "",
      labelText(e),
    ].map(normCardHint).filter(Boolean);
    if (!rawHints.length) return false;
    for (const h of rawHints) {
      if (CARD_NOT_PAYMENT.test(h)) continue;
      if (CARD_FIELD_SIGNAL.test(h)) return true;
    }
    if (rawHints.some((h) => !CARD_NOT_PAYMENT.test(h) && GENERIC_EXPIRY_SIGNAL.test(h))) {
      const f = formOf(e);
      if (f && f.querySelector("input[autocomplete*='cc-'],input[name*='card' i],input[id*='card' i],input[name*='cvv' i],input[name*='cvc' i]")) {
        return true;
      }
    }
    return false;
  }
  function looksLikeCardNumber(raw) {
    if (typeof raw !== "string") return false;
    const s = raw.trim();
    if (!s || !/^[0-9][0-9\s-]{11,24}[0-9]$/.test(s)) return false;
    const digits = s.replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) return false;
    let sum = 0, alt = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let d = digits.charCodeAt(i) - 48;
      if (alt) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      alt = !alt;
    }
    return sum % 10 === 0;
  }
  function states(e, r) {
    const out = [];
    if (e.disabled || e.getAttribute("aria-disabled") === "true") out.push("disabled");
    if (r === "checkbox" || r === "radio" || r === "switch" || r === "menuitemcheckbox" || r === "menuitemradio") {
      const c = e.tagName === "INPUT" ? e.checked : e.getAttribute("aria-checked") === "true";
      out.push(c ? "checked" : "unchecked");
    }
    const ex = e.getAttribute("aria-expanded"); if (ex) out.push(ex === "true" ? "expanded" : "collapsed");
    if (e.getAttribute("aria-selected") === "true" || (e.tagName === "OPTION" && e.selected)) out.push("selected");
    if (e.required || e.getAttribute("aria-required") === "true") out.push("required");
    if (e.readOnly || e.getAttribute("aria-readonly") === "true") out.push("readonly");
    if (e.getAttribute("aria-invalid") === "true") out.push("invalid");
    const active = e.getRootNode().activeElement || document.activeElement;
    if (active === e) out.push("focused");
    if (isPassword(e)) out.push("password");
    if (isCard(e)) out.push("card");
    return out;
  }
  function value(e, r) {
    if (isPassword(e) || isCard(e)) return (e.value || (e.isContentEditable && e.innerText)) ? "(hidden)" : "";
    if (e.tagName === "SELECT") return clean(Array.from(e.selectedOptions).map((o) => o.textContent).join(", "), 120);
    if (e.tagName === "INPUT" || e.tagName === "TEXTAREA") { const ty = (e.getAttribute("type") || "").toLowerCase(); if (["checkbox","radio","button","submit","reset","image","file"].includes(ty)) return ty === "file" && e.files && e.files.length ? Array.from(e.files).map((f) => f.name).join(", ") : ""; return looksLikeCardNumber(e.value) ? "(hidden)" : clean(e.value, 200); }
    if (r === "textbox" && e.isContentEditable) return looksLikeCardNumber(e.innerText) ? "(hidden)" : clean(e.innerText, 200);
    if (r === "slider" || r === "spinbutton" || r === "progressbar") return clean(e.getAttribute("aria-valuenow") || e.value || "", 40);
    return "";
  }
  const SKIP_TAGS = new Set(["SCRIPT","STYLE","NOSCRIPT","TEMPLATE"]);
  const flows = (e) => { const d = getComputedStyle(e).display; return d.startsWith("inline") || d === "contents"; };
  // The words of a block as a person reads them: its own text and that of everything
  // inside it that runs on the same line (links, bold, code, kbd), up to the next
  // block. "plain" is the part that isn't a link's own words.
  function lineText(e) {
    let all = "", plain = "";
    for (const n of kids(e)) {
      if (n.nodeType === 3) { all += n.textContent; plain += n.textContent; continue; }
      if (n.nodeType !== 1 || SKIP_TAGS.has(n.tagName) || n.getAttribute("aria-hidden") === "true") continue;
      if (n.tagName === "BR") { all += " "; plain += " "; continue; }
      if (!flows(n)) continue;
      const s = getComputedStyle(n);
      if (s.display === "none" || s.visibility === "hidden") continue;
      // A field's label is its name already.
      if (n.tagName === "LABEL" && n.control) continue;
      const r = role(n);
      // A link is part of the sentence it's in; a button or a field has its own line.
      if (r === "link") { all += name(n, r) || n.textContent; continue; }
      if (r && INTERACTIVE.has(r)) continue;
      if (n.tagName === "IMG") { const a = n.getAttribute("alt") || ""; all += a; plain += a; continue; }
      const inner = lineText(n);
      all += inner.all; plain += inner.plain;
    }
    return { all, plain };
  }
  // Worth a line: has a letter or a digit (not a lone "|" or "·").
  const wordy = (t) => /[\p{L}\p{N}]/u.test(t);
  function kids(e) {
    if (e.shadowRoot) return Array.from(e.shadowRoot.childNodes);
    if (e.tagName === "SLOT") { const a = e.assignedNodes({ flatten: true }); return a.length ? a : Array.from(e.childNodes); }
    return Array.from(e.childNodes);
  }

  function snapshot(opts) {
    gen++;
    const max = (opts && opts.max) || 4000;
    const entries = [];
    const vw = innerWidth, vh = innerHeight;
    let truncated = false;
    const offscreen = (e) => { const rect = e.getBoundingClientRect(); return rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw; };
    // said: the words here were already given, as an ancestor's name or line of text.
    function walk(node, depth, insideInteractive, said) {
      if (entries.length >= max) { truncated = true; return; }
      if (node.nodeType !== 1) return;
      const e = node;
      if (e.getAttribute("aria-hidden") === "true" || SKIP_TAGS.has(e.tagName)) return;
      if (!visible(e) && e.tagName !== "SLOT" && !e.shadowRoot && getComputedStyle(e).display === "none") return;
      const r = role(e);
      const show = visible(e);
      let included = false;
      let saysText = false;
      if (show && r && (INTERACTIVE.has(r) || STRUCTURE.has(r))) {
        const entry = { ref: refOf(e), depth, role: r, name: name(e, r), value: value(e, r), states: states(e, r) };
        if (r === "heading") entry.level = e.getAttribute("aria-level") || (e.tagName.match(/^H([1-6])$/) || [])[1] || "";
        if (offscreen(e)) entry.offscreen = true;
        if (r === "iframe") entry.iframe = true;
        if (e.tagName === "INPUT" && (e.getAttribute("type") || "").toLowerCase() === "file") entry.file = true;
        entries.push(entry);
        included = true;
        saysText = r === "heading" && !!entry.name;
      } else if (show && !insideInteractive && !said && e.getAttribute("draggable") === "true") {
        // Something to drag that isn't a link or a picture (a card, a column, a list item).
        const entry = { ref: refOf(e), depth, role: "draggable", name: clean(e.getAttribute("aria-label") || textOf(e), 80), value: "", states: [] };
        if (offscreen(e)) entry.offscreen = true;
        entries.push(entry);
        included = true;
        saysText = true;
      } else if (show && !insideInteractive && !said && !flows(e) && !(e.tagName === "LABEL" && e.control)) {
        // A block of text: one line, links and all. Not when it's only a link's or a button's words.
        const { all, plain } = lineText(e);
        const t = clean(all, 200);
        if (t && wordy(plain)) {
          const entry = { ref: refOf(e), depth, role: "text", name: t, value: "", states: [] };
          if (getComputedStyle(e).cursor === "pointer") entry.states.push("clickable");
          entries.push(entry);
          saysText = true;
        }
      }
      const interactive = insideInteractive || (included && INTERACTIVE.has(r) && r !== "gridcell");
      if (r === "iframe" || (included && (r === "button" || r === "link" || r === "textbox" || r === "combobox" || r === "searchbox" || r === "option"))) return;
      // Below a line of text, only what's on its own line again (another block) speaks for itself.
      for (const k of kids(e)) walk(k, included ? depth + 1 : depth, interactive, said || (saysText && included));
    }
    walk(document.documentElement, 0, false, false);
    return { gen, url: location.href, title: document.title, entries, truncated, focused: document.activeElement && document.activeElement !== document.body ? refOf(document.activeElement) : null };
  }

  // Ready to act on: in the document, shown, enabled, scrolled into view, and
  // still for two frames. Returns its middle in this frame's viewport.
  async function actionable(ref, opts) {
    const e = el(ref);
    if (!e) return { ok: false, reason: "stale", message: "That ref is gone: the page changed since the snapshot. Take a new snapshot." };
    if (opts && opts.scroll !== false) e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    let prev = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const r = e.getBoundingClientRect();
      const key = [r.x, r.y, r.width, r.height].map((n) => Math.round(n)).join(",");
      if (key === prev) break;
      prev = key;
    }
    if (!visible(e)) return { ok: false, reason: "hidden", message: describe(e) + " isn't shown." };
    if (opts && opts.enabled && (e.disabled || e.getAttribute("aria-disabled") === "true")) return { ok: false, reason: "disabled", message: describe(e) + " is disabled." };
    const r = e.getBoundingClientRect();
    return { ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  }
  function describe(e) {
    const r = role(e);
    const n = r ? name(e, r) : clean(e.getAttribute("aria-label") || textOf(e), 60);
    return (r || e.tagName.toLowerCase()) + (n ? ' "' + n + '"' : "");
  }
  // A label stands for its field.
  function control(e) { return e && e.tagName === "LABEL" && e.control ? e.control : e; }
  function isEditable(e) {
    if (!e) return false;
    if (e.tagName === "TEXTAREA") return !e.disabled && !e.readOnly;
    if (e.tagName === "INPUT") { const ty = (e.getAttribute("type") || "text").toLowerCase(); return !["checkbox","radio","button","submit","reset","image","file","range","color","hidden"].includes(ty) && !e.disabled && !e.readOnly; }
    return e.isContentEditable || ["textbox","searchbox","combobox"].includes(e.getAttribute("role") || "");
  }
  // What is actually under that point: the element, something inside it, or what covers it.
  function hit(ref, x, y) {
    const e = el(ref);
    if (!e) return { ok: false, message: "stale" };
    let top = document.elementFromPoint(x, y);
    while (top && top.shadowRoot) { const inner = top.shadowRoot.elementFromPoint(x, y); if (!inner || inner === top) break; top = inner; }
    if (!top) return { ok: false, message: describe(e) + " is outside the visible page." };
    if (top === e || e.contains(top) || (top.getRootNode() !== document && e.contains(top.getRootNode().host)) || (e.tagName === "LABEL" && e.control === top) || top.tagName === "IFRAME" && e.tagName === "IFRAME") return { ok: true };
    return { ok: false, message: describe(e) + " is covered by " + describe(top) + "." };
  }
  function textIncludes(t) { return (document.body ? document.body.innerText : "").includes(t); }
  function refVisible(ref) { const e = el(ref); return !!e && visible(e); }
  function refFor() { return refOf(this); }
  // Handles go on from where the last document's stopped (the driver says where), so a
  // handle from a page that's gone never names something on the new one.
  const startAt = (n) => { if (Number.isInteger(n) && n > next) next = n; return next; };
  // The element with the keyboard, through open shadow roots.
  function focused() { let e = document.activeElement; while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return e; }
  // What a click on it would do, and what has the keyboard: main asks the person
  // before a step that can't be undone (shared/browser-permission.ts).
  const ACTIVE = "button,a[href],input[type=submit],input[type=button],input[type=image],input[type=reset],[role=button],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=tab],[role=switch]";
  function formOf(e) { return e.form || (e.closest && e.closest("form")) || null; }
  function formFacts(f) { return f ? { method: (f.getAttribute("method") || "get").toLowerCase(), passwords: f.querySelectorAll("input[type=password]").length } : {}; }
  function submits(e) { const t = e.tagName, ty = (e.getAttribute("type") || "").toLowerCase(); return !!formOf(e) && (t === "BUTTON" && (ty === "" || ty === "submit") || t === "INPUT" && (ty === "submit" || ty === "image")); }
  // What a step would send, shown with the ask: the fields around it as they are now.
  // Its form; else the wrapper around it that holds fields, out to the first that's a
  // whole (a dialog, a region, a section: a message window), at most a dozen fields,
  // and never into a wrapper holding a form it isn't in (the page's search).
  const FIELD = "input,textarea,select,[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only],[role=textbox],[role=combobox],[role=radio],[role=checkbox],[role=switch]";
  const WHOLE = "form,dialog,section,article,fieldset,[role=dialog],[role=alertdialog],[role=region],[role=form],[role=main]";
  const SECRET = /password|passwd|one-time-code|cc-number|cc-csc|cc-exp/i;
  function scopeOf(a) {
    const f = formOf(a);
    if (f) return f;
    // Its window (a compose dialog): forms inside it are the same message's (Gmail keeps To and
    // Subject in a form, the body and Send outside it); only forms beyond it are another thing's.
    const home = a.closest("dialog,[role=dialog],[role=alertdialog]");
    let best = null;
    for (let p = a.parentElement, i = 0; p && i < 15; p = p.parentElement, i++) {
      let n = 0;
      for (const x of p.querySelectorAll(FIELD)) if (visible(x) && ++n > 12) break;
      if (n > 12) break;
      if (n > 0) best = p;
      if (p === document.body || (best && p.matches(WHOLE))) break;
      const up = p.parentElement;
      if (best && up && !(home && home.contains(up)) && Array.from(up.querySelectorAll("form")).some((x) => !x.contains(a))) break;
    }
    return best;
  }
  function fieldsNear(a) {
    const scope = a && scopeOf(a);
    if (!scope) return [];
    const out = [], taken = [], to = [];
    // A message's recipients, as chips (Gmail's carry the address).
    for (const c of scope.querySelectorAll("[email],[data-hovercard-id]")) {
      const v = (c.getAttribute("email") || c.getAttribute("data-hovercard-id") || "").trim();
      if (v.includes("@") && !to.includes(v) && visible(c)) to.push(v);
    }
    if (to.length) out.push({ label: "", value: clean(to.join(", "), 400), kind: "to" });
    for (const e of scope.querySelectorAll(FIELD)) {
      if (out.length >= 12) break;
      if (!visible(e) || taken.some((x) => x.contains(e))) continue;
      const t = e.tagName, ty = (e.getAttribute("type") || "").toLowerCase(), r = role(e) || "";
      if (t === "INPUT" && /^(hidden|submit|button|image|reset|file)$/.test(ty)) continue;
      let label = name(e, r), v;
      if (isPassword(e) || isCard(e) || SECRET.test(e.getAttribute("autocomplete") || "") || SECRET.test(e.getAttribute("name") || "") || looksLikeCardNumber(e.value || (e.isContentEditable ? e.innerText : ""))) v = (e.value || (e.isContentEditable && e.innerText)) ? "•••" : "";
      else if (r === "checkbox" || r === "radio" || r === "switch") {
        if (!(t === "INPUT" ? e.checked : e.getAttribute("aria-checked") === "true")) continue;
        const g = e.closest("[role=radiogroup],[role=group],[role=listitem],fieldset");
        const gl = g ? (labelText(g) || (g.querySelector("legend,[role=heading]") ? textOf(g.querySelector("legend,[role=heading]")) : "")) : "";
        v = label || "✓";
        label = gl || label;
      } else if (t === "SELECT") v = value(e, r);
      else if (t === "INPUT" || t === "TEXTAREA") v = e.value;
      else if (e.isContentEditable || r === "textbox") v = e.innerText;
      else v = e.getAttribute("aria-valuetext") || "";
      v = clean(v, 400);
      if (!v) continue;
      taken.push(e);
      out.push({ label: clean(label, 80), value: v });
    }
    return out;
  }
  function clickInfo(e) {
    if (!e) return null;
    const a = (e.closest && e.closest(ACTIVE)) || e;
    const r = role(a) || "";
    const n = name(a, r) || clean(a.getAttribute("aria-label") || a.getAttribute("title") || textOf(a), 80);
    const s = submits(a);
    const ty = (a.getAttribute("type") || "").toLowerCase();
    const fields = fieldsNear(a);
    return Object.assign({ name: n, role: r, tag: a.tagName.toLowerCase(), submits: s }, ty ? { type: ty } : {}, s ? formFacts(formOf(a)) : {}, fields.length ? { fields } : {});
  }
  // What a script may act on, for asking first (shared/browser-permission.ts scriptRisk): the
  // controls its quoted names find, in this page and the same-site frames it can reach.
  function scriptTargets(probe) {
    const docs = [document];
    for (let i = 0; i < docs.length; i++) for (const f of queryAllDeep(docs[i], "iframe,frame")) if (f.contentDocument) docs.push(f.contentDocument);
    const CONTROL = ACTIVE + ",input,form";
    // Each page, and every open shadow root in it.
    const roots = docs.flatMap((d) => [d, ...queryAllDeep(d, "*").map((e) => e.shadowRoot).filter(Boolean)]);
    const found = new Set();
    for (const doc of docs) for (const n of probe.names) {
      const id = doc.getElementById(n);
      if (id) found.add(id);
      for (const e of doc.getElementsByName(n)) found.add(e);
      for (const e of doc.getElementsByClassName(n)) found.add(e);
    }
    for (const n of probe.names) {
      try { document.querySelector(n); } catch { continue; } // Text that isn't a selector.
      for (const root of roots) for (const e of root.querySelectorAll(n)) found.add(e);
    }
    const broad = probe.all || found.size === 0;
    const controls = new Set();
    for (const e of found) {
      controls.add(e.closest(ACTIVE) || e);
      for (const c of e.querySelectorAll(CONTROL)) controls.add(c);
      if (probe.forms && formOf(e)) controls.add(formOf(e));
    }
    if (broad) for (const root of roots) for (const c of root.querySelectorAll(ACTIVE + ",form")) controls.add(c);
    const out = new Map();
    for (const c of controls) {
      const form = c.tagName === "FORM";
      const r = form ? "form" : role(c) || "";
      const s = form || submits(c);
      const button = form ? Array.from(c.elements).find((x) => submits(x)) : c;
      const n = button ? name(button, role(button) || "") || clean(button.getAttribute("aria-label") || button.getAttribute("title") || textOf(button), 80) : "";
      const ty = isPassword(c) ? "password" : (c.getAttribute("type") || "").toLowerCase();
      const info = Object.assign({ name: n, role: r, tag: c.tagName.toLowerCase(), submits: s }, ty ? { type: ty } : {}, s ? formFacts(form ? c : formOf(c)) : {});
      out.set(JSON.stringify(info), info);
    }
    return { controls: [...out.values()], broad };
  }
  function clickAt(x, y) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    let top = document.elementFromPoint(x, y);
    while (top && top.shadowRoot) { const inner = top.shadowRoot.elementFromPoint(x, y); if (!inner || inner === top) break; top = inner; }
    return top && top.tagName !== "IFRAME" ? clickInfo(top) : null;
  }
  const SENDISH = /(^|[^\p{L}])(send|post|reply|comment|submit|tweet|enviar|envoyer|senden|absenden|发送|提交|发布)([^\p{L}]|$)/iu;
  function focusInfo() {
    if (!document.hasFocus()) return null;
    const e = focused();
    if (!e || e === document.body || e === document.documentElement) return null;
    const editable = isEditable(e);
    const f = formOf(e);
    let action = "";
    if (f) { const b = f.querySelector("button[type=submit],button:not([type]),input[type=submit],input[type=image]"); if (b) action = name(b, role(b) || "button"); }
    if (!action && editable) {
      // A message box's Send button: the nearest shown one, up to six wrappers out.
      for (let p = e.parentElement, i = 0; i < 6 && p && !action; i++, p = p.parentElement) {
        for (const b of p.querySelectorAll("button,[role=button],input[type=submit]")) { const n = name(b, role(b) || "button"); if (n && SENDISH.test(n) && visible(b)) { action = n; break; } }
      }
    }
    const ty = (e.getAttribute("type") || "").toLowerCase();
    const fields = editable ? fieldsNear(e) : [];
    return Object.assign({ tag: e.tagName.toLowerCase(), editable, singleLine: e.tagName === "INPUT" && editable, inForm: !!f }, ty ? { type: ty } : {}, formFacts(f), action ? { action: clean(action, 80) } : {}, fields.length ? { fields } : {});
  }
  const LOGIN_USER_RE = /email|e-mail|user|username|login|account|identifier|phone|handle|userid/i;
  const CHALLENGE_RE = /captcha|recaptcha|hcaptcha|turnstile|two[- ]factor|2fa|authenticator|verification code|one[- ]time|otp|passkey|security key|approve on your/i;
  function isStrictPasswordInput(e) {
    return !!e && e.tagName === "INPUT" && (e.getAttribute("type") || "").toLowerCase() === "password";
  }
  function queryAllDeep(root, selector) {
    const out = [];
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || !node.querySelectorAll) continue;
      for (const e of node.querySelectorAll(selector)) out.push(e);
      for (const e of node.querySelectorAll("*")) {
        if (e.shadowRoot) stack.push(e.shadowRoot);
      }
    }
    return out;
  }
  function findAllPasswords(root) {
    return queryAllDeep(root || document, "input").filter((e) => isStrictPasswordInput(e));
  }
  function findVisiblePasswords() {
    return findAllPasswords(document).filter((e) => visible(e) && !e.disabled && !e.readOnly);
  }
  function findLoginElements() {
    const pws = findVisiblePasswords();
    if (!pws.length) return { pw: null, user: null, submit: null, passwordCount: 0, scope: null, formAction: null };
    const pw = pws[0];
    const f = formOf(pw);
    const scope = f || scopeOf(pw) || document.body;
    const scopePws = scope ? findAllPasswords(scope).filter((e) => visible(e)) : pws;
    let formAction = null;
    if (f) {
      const rawAction = f.getAttribute("action");
      if (rawAction && rawAction.trim()) {
        try { formAction = new URL(rawAction.trim(), location.href).href; } catch { formAction = rawAction.trim(); }
      }
    }
    let user = null;
    if (scope) {
      const inputs = queryAllDeep(scope, "input").filter((e) => visible(e) && !e.disabled && !e.readOnly && !isStrictPasswordInput(e) && !isPassword(e) && !isCard(e));
      const candidates = inputs.filter((e) => {
        const ty = (e.getAttribute("type") || "text").toLowerCase();
        return ty === "email" || ty === "text" || ty === "tel" || ty === "username" || ty === "";
      });
      user =
        candidates.find((e) => /\b(username|email)\b/i.test(e.getAttribute("autocomplete") || "")) ||
        candidates.find((e) => (e.getAttribute("type") || "").toLowerCase() === "email") ||
        candidates.find((e) => LOGIN_USER_RE.test([e.getAttribute("name"), e.id, e.getAttribute("placeholder"), labelText(e), e.getAttribute("aria-label")].filter(Boolean).join(" "))) ||
        candidates.find((e) => (e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ||
        null;
    }
    let submit = null;
    if (scope) {
      submit =
        queryAllDeep(scope, "button[type=submit],input[type=submit],button:not([type])").find((b) => visible(b) && !b.disabled) ||
        queryAllDeep(scope, "button,[role=button]").find((b) => visible(b) && !b.disabled && /(sign in|log in|login|continue|next|submit|登录)/i.test(textOf(b) || b.getAttribute("aria-label") || "")) ||
        null;
    }
    return { pw, user, submit, passwordCount: scopePws.length, scope, formAction };
  }
  function loginFormInfo() {
    const found = findLoginElements();
    const bodyText = clean(document.body ? document.body.innerText : "", 4000);
    const hasChallenge =
      CHALLENGE_RE.test(bodyText) ||
      !!document.querySelector("iframe[src*='recaptcha'],iframe[src*='hcaptcha'],iframe[src*='turnstile'],input[autocomplete='one-time-code']");
    let anchorRect;
    try {
      const target = found.user || found.pw;
      if (target && window === window.top) {
        const r = target.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          anchorRect = {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
            viewportWidth: Math.round(window.innerWidth || 0),
            viewportHeight: Math.round(window.innerHeight || 0),
          };
        }
      }
    } catch {}
    return {
      hasPassword: !!found.pw,
      hasUsername: !!found.user,
      passwordCount: found.passwordCount,
      hasSubmit: !!found.submit,
      hasChallenge,
      ...(found.formAction ? { formAction: found.formAction } : {}),
      ...(anchorRect ? { anchorRect } : {}),
    };
  }
  async function loginFieldPoint(which) {
    const found = findLoginElements();
    const e = which === "password" ? found.pw : found.user;
    if (!e) return { ok: false };
    const ref = refOf(e);
    const pt = await actionable(ref, { enabled: true });
    if (!pt || !pt.ok) return { ok: false };
    const h = hit(ref, pt.x, pt.y);
    if (!h || !h.ok) return { ok: false };
    return { ok: true, x: pt.x, y: pt.y };
  }
  function focusLoginField(which) {
    const found = findLoginElements();
    const e = which === "password" ? found.pw : found.user;
    if (!e || !visible(e) || e.disabled || e.readOnly) return false;
    if (which === "password" && !isStrictPasswordInput(e)) return false;
    try { e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch {}
    e.focus();
    try {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(e, "");
      else e.value = "";
      e.dispatchEvent(new Event("input", { bubbles: true }));
    } catch {}
    if (typeof e.select === "function") e.select();
    return focused() === e;
  }
  function verifyLoginFieldFocus(which) {
    if (!document.hasFocus()) return false;
    const active = focused();
    if (!active) return false;
    const found = findLoginElements();
    const expected = which === "password" ? found.pw : found.user;
    if (!expected || active !== expected) return false;
    if (which === "password") return isStrictPasswordInput(active);
    return active.tagName === "INPUT" && !isStrictPasswordInput(active);
  }
  function clearLoginPassword() {
    // Clear ALL password inputs (visible or hidden, including inside open shadow roots).
    const pws = findAllPasswords(document);
    let cleared = 0;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    for (const e of pws) {
      try {
        if (setter) setter.call(e, "");
        else e.value = "";
        e.dispatchEvent(new Event("input", { bubbles: true }));
        e.dispatchEvent(new Event("change", { bubbles: true }));
        if (focused() === e) e.blur();
        cleared++;
      } catch {}
    }
    return cleared;
  }
  function submitLoginForm() {
    const found = findLoginElements();
    if (found.submit && visible(found.submit) && !found.submit.disabled) {
      found.submit.click();
      return "clicked";
    }
    const f = found.pw ? formOf(found.pw) : null;
    if (f && typeof f.requestSubmit === "function") {
      try { f.requestSubmit(); return "submitted"; } catch {}
    }
    if (found.pw) {
      found.pw.focus();
      return "focus_enter";
    }
    return "none";
  }
  globalThis.__feynest = { startAt, focusedIsPassword: () => document.hasFocus() && !!focused() && isPassword(focused()), focusedIsCard: () => document.hasFocus() && !!focused() && isCard(focused()), snapshot, el, actionable, hit, describe: (ref) => { const e = el(ref); return e ? describe(e) : null; }, textIncludes, refVisible, refFor, isPassword: (ref) => { const e = control(el(ref)); return !!e && isPassword(e); }, isCard: (ref) => { const e = control(el(ref)); return !!e && isCard(e); }, isEditable: (ref) => isEditable(control(el(ref))), control: (ref) => control(el(ref)), clickInfo: (ref) => clickInfo(el(ref)), clickAt, scriptTargets, focusInfo, loginFormInfo, loginFieldPoint, focusLoginField, verifyLoginFieldFocus, clearLoginPassword, submitLoginForm, hasVisiblePassword: () => findVisiblePasswords().length > 0 };
  return true;
})()
`;
