import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { PAGE_SCRIPT } from "../shared/browser-page-script";
import { TASK_APPROVAL_MS, answersFor, approvalFrom, approvalHost, asks, cleanSiteRule, clickRisk, effectiveLevel, isMoneySite, keyRisk, scriptProbe, scriptRisk, siteRuleFor, standingApproval, taskConflict, type ClickInfo, type FocusInfo } from "../shared/browser-permission";

const button = (name: string, over: Partial<ClickInfo> = {}): ClickInfo => ({ name, role: "button", tag: "button", ...over });
const kind = (c: ClickInfo) => clickRisk(c)?.kind ?? null;

test("the level: the more guarded of the agent's and the tile's, else the workdesk's, else Ask for big steps", () => {
  assert.equal(effectiveLevel({}), "big");
  assert.equal(effectiveLevel({ workdesk: "full" }), "full");
  assert.equal(effectiveLevel({ workdesk: "look", tile: "full" }), "full");
  assert.equal(effectiveLevel({ workdesk: "full", agent: "every" }), "every");
  assert.equal(effectiveLevel({ agent: "look", tile: "full" }), "look");
  assert.equal(effectiveLevel({ agent: "full", tile: "big" }), "big");
  assert.equal(effectiveLevel({ workdesk: "nonsense" as never }), "big");
});

test("buttons that send, submit, post, delete, publish or pay are risky; ordinary ones aren't", () => {
  assert.equal(kind(button("Send ‪(⌘Enter)‬", { tag: "div" })), "send", "Gmail's Send, with its shortcut hint");
  assert.equal(kind(button("Submit", { tag: "div" })), "submit", "Google Forms' Submit");
  assert.equal(kind(button("Post")), "post");
  assert.equal(kind(button("Delete")), "delete");
  assert.equal(kind(button("Publish")), "publish");
  assert.equal(kind(button("Merge pull request")), "publish");
  assert.equal(kind(button("发送")), "send");
  assert.equal(kind(button("Bold")), null);
  assert.equal(kind(button("Reply")), null, "Reply only opens the editor");
  assert.equal(kind(button("Sender details")), null, "a word inside another isn't the word");
  assert.equal(kind(button("Search")), null);
});

test("the always-ask set: paying, passwords, deleting forever, new accounts, sharing", () => {
  assert.equal(kind(button("Buy now")), "pay");
  assert.equal(kind(button("Place your order")), "pay");
  assert.equal(kind(button("Change password")), "security");
  assert.equal(kind(button("Delete forever")), "delete_forever");
  assert.equal(kind(button("Empty trash")), "delete_forever");
  assert.equal(kind(button("Create account")), "account");
  assert.equal(kind(button("Share")), "share");
  // A password form with a new and a repeated password is a password change, whatever its button says.
  assert.equal(kind(button("Save", { submits: true, method: "post", passwords: 2 })), "security");
});

test("forms: one sent to the server asks, a search doesn't; text that merely says Delete isn't a button", () => {
  assert.equal(kind(button("Continue", { submits: true, method: "post" })), "submit");
  assert.equal(kind(button("Go", { submits: true, method: "get" })), null);
  assert.equal(kind({ name: "Delete", role: "heading", tag: "h2" }), null);
  assert.equal(kind({ name: "Share", role: "link", tag: "a" }), null, "a Share link only opens a panel");
  assert.equal(kind({ name: "Delete", role: "", tag: "input", type: "submit", submits: true, method: "post" }), "delete");
});

const field = (over: Partial<FocusInfo> = {}): FocusInfo => ({ tag: "input", editable: true, singleLine: true, inForm: true, method: "post", ...over });

test("keys: Enter submits a form sent to the server, not a search; Cmd or Ctrl+Enter sends from a message box", () => {
  assert.equal(keyRisk("Enter", field({ action: "Sign in" }))?.kind, "submit");
  assert.equal(keyRisk("Enter", field({ method: "get" })), null, "a search box");
  assert.equal(keyRisk("Enter", field({ method: "get", action: "Send" }))?.kind, "send");
  assert.equal(keyRisk("Meta+Enter", field({ tag: "div", singleLine: false, inForm: false, action: "Send" }))?.kind, "send");
  assert.equal(keyRisk("Control+Enter", field({ tag: "div", singleLine: false, inForm: false }))?.kind, "send");
  assert.equal(keyRisk("Enter", field({ tag: "div", singleLine: false, inForm: false, action: "Send" }))?.kind, "send", "Enter in Slack's box");
  assert.equal(keyRisk("Shift+Enter", field({ tag: "div", singleLine: false, inForm: false, action: "Send" })), null, "a new line");
  assert.equal(keyRisk("Enter", field({ tag: "textarea", singleLine: false, inForm: false })), null, "a new line in a plain text area");
  assert.equal(keyRisk("Tab", field()), null);
  assert.equal(keyRisk("Enter", null), null);
  assert.equal(keyRisk("Enter", field({ passwords: 2 }))?.kind, "security");
});

test("which levels ask", () => {
  const send = { kind: "send" as const, label: "Send" };
  const pay = { kind: "pay" as const, label: "Buy" };
  const script = { kind: "script" as const, label: "Run a script" };
  for (const level of ["look", "every"] as const) assert.equal(asks(level, null), true, level);
  assert.equal(asks("big", null), false);
  assert.equal(asks("big", send), true);
  assert.equal(asks("big", script), true);
  assert.equal(asks("full", send), false);
  assert.equal(asks("full", script), false);
  assert.equal(asks("full", pay), true);
});

test("standing approvals: by host, kind and agent; a task one ends; paying and passwords never stand", () => {
  assert.equal(approvalHost("https://Mail.Google.com/mail/u/0/#inbox"), "mail.google.com");
  assert.equal(approvalHost("file:///Users/x/a.html"), null);
  assert.equal(approvalHost("not a url"), null);
  assert.deepEqual(answersFor({ kind: "send", url: "https://mail.google.com/" }), ["once", "task", "site", "deny"]);
  assert.deepEqual(answersFor({ kind: "pay", url: "https://shop.test/" }), ["once", "deny"]);
  assert.deepEqual(answersFor({ kind: "security", url: "https://myaccount.google.com/" }), ["once", "deny"]);
  assert.deepEqual(answersFor({ kind: null, url: "https://mail.google.com/" }), ["once", "deny"]);
  assert.deepEqual(answersFor({ kind: "send", url: "file:///a.html" }), ["once", "deny"]);
  const ask = { actor: "terminal:1", kind: "send" as const, url: "https://mail.google.com/mail/u/0/", what: 'Click "Send"' };
  assert.equal(approvalFrom(ask, "once", 0, "a"), null);
  assert.equal(approvalFrom({ ...ask, kind: "pay" }, "site", 0, "a"), null);
  const task = approvalFrom(ask, "task", 1000, "a")!;
  assert.deepEqual(task, { id: "a", scope: "task", actor: "terminal:1", host: "mail.google.com", kind: "send", what: 'Click "Send"', at: 1000, until: 1000 + TASK_APPROVAL_MS });
  const site = approvalFrom(ask, "site", 1000, "b")!;
  assert.equal(site.until, undefined);
  assert.equal(standingApproval([task], "terminal:1", "https://mail.google.com/x", "send", 2000)?.id, "a");
  assert.equal(standingApproval([task], "terminal:2", "https://mail.google.com/x", "send", 2000), null, "a task approval is its agent's");
  assert.equal(standingApproval([task], "terminal:1", "https://mail.google.com/x", "send", 1000 + TASK_APPROVAL_MS), null, "and ends");
  assert.equal(standingApproval([task], "terminal:1", "https://docs.google.com/x", "send", 2000), null, "another site");
  assert.equal(standingApproval([task], "terminal:1", "https://mail.google.com/x", "delete", 2000), null, "another kind");
  assert.equal(standingApproval([site], "terminal:9", "https://mail.google.com/x", "send", 9e15)?.id, "b");
  assert.equal(standingApproval([{ ...site, kind: "pay" }], "terminal:9", "https://mail.google.com/x", "pay", 0), null);
});

test("a site's rule takes the workdesk's place there, and is a limit like the agent's and the tile's", () => {
  assert.equal(effectiveLevel({ workdesk: "big", site: "full" }), "full", "Sheets allowed Full access");
  assert.equal(effectiveLevel({ workdesk: "full", site: "look" }), "look", "a bank kept to Look only");
  assert.equal(effectiveLevel({ tile: "full", agent: "full", site: "look" }), "look", "the tile and agent don't free it");
  assert.equal(effectiveLevel({ agent: "look", site: "full" }), "look", "an agent kept to Look only stays so");
  assert.equal(effectiveLevel({ workdesk: "look", site: null }), "look");
});

test("site rules: by host or a domain it's in; banks and payment sites start Look only; a rule of the person's beats that", () => {
  const rules = { "docs.google.com": { level: "full" as const }, "example.com": { level: "every" as const } };
  assert.deepEqual(siteRuleFor(rules, "https://docs.google.com/spreadsheets/d/1"), { host: "docs.google.com", rule: { level: "full" }, builtin: false });
  assert.equal(siteRuleFor(rules, "https://www.example.com/a")?.host, "example.com");
  assert.equal(siteRuleFor(rules, "https://mail.google.com/"), null);
  for (const h of ["www.paypal.com", "online.chase.com", "netbanking.hdfcbank.com", "www.bankofamerica.com", "pay.google.com", "checkout.stripe.com", "www.icbc.com.cn", "retail.onlinesbi.sbi", "www.phonepe.com", "netbanking.kotak.com"]) {
    assert.equal(isMoneySite(h), true, h);
    assert.deepEqual(siteRuleFor({}, `https://${h}/`)?.rule, { level: "look" }, h);
  }
  for (const h of ["mail.google.com", "docs.google.com", "notion.so", "forms.gle", "github.com"]) assert.equal(isMoneySite(h), false, h);
  assert.deepEqual(siteRuleFor({ "paypal.com": { level: "big" } }, "https://www.paypal.com/")?.rule, { level: "big" });
  assert.equal(siteRuleFor({}, "file:///a.html"), null);
  assert.equal(siteRuleFor({ localhost: { level: "look" } }, "http://localhost:5173/")?.host, "localhost", "a one-word host");
});

test("under Full access a site may stop deleting for good, new accounts and sharing asking; never paying or passwords", () => {
  const share = { kind: "share" as const, label: "Share" };
  assert.equal(asks("full", share), true);
  assert.equal(asks("full", share, ["share"]), false);
  assert.equal(asks("big", share, ["share"]), true, "only under Full access");
  assert.equal(asks("full", { kind: "pay", label: "Buy" }, ["pay" as never]), true);
  assert.deepEqual(cleanSiteRule({ level: "full", allow: ["share", "pay", "security", "account", "share"] }), { level: "full", allow: ["share", "account"] });
  assert.equal(cleanSiteRule({ level: "yolo" }), null);
  assert.equal(cleanSiteRule("full"), null);
});

test("a risky step that goes against the agent's task: its words say not to, its leave-alone names it, or it's a draft", () => {
  const t = (body: string, leaveAlone = "", title = "Work") => ({ title, body, leaveAlone });
  assert.equal(taskConflict("send", t("Write to Ada.", "Never send a real email or submit the GoToGuy form.")), "Never send a real email or submit the GoToGuy form.");
  assert.equal(taskConflict("submit", t("", "Never send a real email or submit the GoToGuy form.")), "Never send a real email or submit the GoToGuy form.");
  assert.equal(taskConflict("delete", t("", "Never send a real email or submit the GoToGuy form.")), null);
  assert.match(taskConflict("submit", t("Fill in the form. Nothing real gets sent or submitted.")) ?? "", /Nothing real/);
  assert.match(taskConflict("send", t("Reply to Ada; don't send it, I'll check first.")) ?? "", /don't send/);
  assert.equal(taskConflict("send", t("", "", "Draft a reply to Ada's email")), "Draft a reply to Ada's email");
  assert.equal(taskConflict("send", t("Draft a reply to Ada and send it once it reads well.")), null, "told to send");
  assert.equal(taskConflict("send", t("Reply to Ada's email")), null);
  assert.equal(taskConflict("delete", t("Clean up the inbox: delete the newsletters.")), null);
  assert.match(taskConflict("send", t("整理邮件，不要发送任何邮件。")) ?? "", /不要发送/);
  assert.equal(taskConflict("send", null), null);
  assert.deepEqual(answersFor({ kind: "send", url: "https://mail.google.com/", mismatch: "Never send" }), ["once", "deny"]);
});

/* ---------- page scripts ---------- */

/** The page script's own scriptTargets, run on a page made of this HTML. */
function targetsOn(html: string, script: string) {
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  dom.window.eval(PAGE_SCRIPT);
  const probe = scriptProbe(script);
  if (!probe) return null;
  return JSON.parse(dom.window.eval(`JSON.stringify(__feynest.scriptTargets(${JSON.stringify(probe)}))`));
}
const scriptKind = (html: string, script: string) => scriptRisk(script, targetsOn(html, script)).kind;

const SHOP = `<form method="post"><input id="qty" name="qty"><button id="go">Buy now</button></form><button id="more">Show more</button><button class="share">Share</button>`;
const ACCOUNT = `<form method="post" id="pw"><input type="password" name="a"><input type="password" name="b"><button id="ok">Save</button></form><button id="more">Show more</button>`;

test("a script that reads, or acts on an ordinary control, is just a script", () => {
  for (const script of [
    "document.title",
    "(function () { return [...document.querySelectorAll('button')].map((b) => b.textContent); })()",
    "document.querySelector('#go').getAttribute('type')",
    "document.getElementById('more').click()",
    "document.querySelector(\"#more\").click() // don't worry",
    "window.scrollTo(0, 500)",
    "document.querySelector('#qty').value = '2'",
    "store.subscribe(() => {}); document.querySelector('#more').click()",
  ]) assert.equal(scriptKind(SHOP, script), "script", script);
});

test("a script that goes for a paying control is paying, however it finds it", () => {
  for (const script of [
    "document.querySelector('#go').click()",
    "document.getElementById('go').click()",
    "document.querySelector('#go')['cl' + 'ick']()",
    "document.forms[0].submit()",
    "document.querySelector('#qty').form.requestSubmit()",
    "document.querySelector('#qty').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))",
    "const id = 'g' + 'o'; document.getElementById(id).click()",
    "document.querySelectorAll('button')[0].click()",
    "[...document.querySelectorAll('div')].find((b) => b.textContent === 'Buy').click()",
    "fetch('/checkout', { method: 'POST' })",
    "window.app.payNow(); fetch('/x')",
  ]) assert.equal(scriptKind(SHOP, script), "pay", script);
  const shadow = `<div id="host"></div>`;
  const dom = new JSDOM(shadow, { runScripts: "outside-only" });
  dom.window.document.getElementById("host")!.attachShadow({ mode: "open" }).innerHTML = `<button id="go">Place order</button>`;
  dom.window.eval(PAGE_SCRIPT);
  const script = "document.querySelector('#host').shadowRoot.querySelector('#go').click()";
  assert.equal(scriptRisk(script, dom.window.eval(`__feynest.scriptTargets(${JSON.stringify(scriptProbe(script))})`)).kind, "pay");
});

test("a script that sends a password form or fills a password is a security change", () => {
  for (const script of [
    "document.querySelector('#ok').click()",
    "document.querySelector('#pw').submit()",
    "document.querySelector('[name=a]').value = 'x'",
    "fetch('/api/changePassword', { method: 'POST' })",
  ]) assert.equal(scriptKind(ACCOUNT, script), "security", script);
  assert.equal(scriptKind(ACCOUNT, "document.querySelector('#more').click()"), "script");
});

test("a script aimed at Share is sharing; one that only might be isn't", () => {
  assert.equal(scriptKind(`<button class="share">Share</button>`, "document.querySelector('.share').click()"), "share");
  assert.equal(scriptKind(`<button class="share">Share</button>`, "document.querySelector('.gone').click()"), "script");
  // Sharing may be allowed on a site without asking; it doesn't hide paying in the same script.
  assert.equal(scriptKind(`<button class="share">Share</button>`, "document.querySelector('.share').click(); fetch('/checkout')"), "pay");
});
