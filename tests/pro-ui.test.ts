import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { BillingSummaryV1, ProApi, ProDevice, ProState, RecoveryBannerV1 } from "../shared/pro-account";
import { registerProIpc } from "../electron/pro-client/ipc";
import { PlanAccountSettings, PlanAccountView, formatMoney, formatStored } from "../src/components/PlanAccountSettings";
import { useProStore } from "../src/stores/proStore";
import { useLocaleStore } from "../src/stores/localeStore";
import { ensureLocaleLoaded } from "../src/i18n/useT";
import { proWords as en } from "../src/i18n/pro.en";
import { proWords as zh } from "../src/i18n/pro.zh";
import { DAY, activeSummary, grantOf, proUsage, summaryOf } from "./pro-cloud-fake";
import { Rig } from "./pro-rig";

const NOW = Date.UTC(2027, 0, 10, 12);
const source = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const device = (over: Partial<ProDevice> = {}): ProDevice => ({ deviceId: "d1", name: "Studio Mac", kind: "mac", enrollment: "trusted_device", addedAt: NOW, lastSeenAt: NOW, current: true, ...over });
const signedOut = (over: Partial<ProState> = {}): ProState => ({
  providers: { apple: true, google: true, github: true }, account: null, summary: null, refundedRenewing: null, devices: [], signingIn: null, checkout: null, deletion: null, checkedAt: null, ...over,
});
const signedIn = (summary: BillingSummaryV1 | null, over: Partial<ProState> = {}): ProState =>
  signedOut({ account: { accountId: "acct_1", enrollment: "trusted_device", identities: [{ provider: "github", subjectRef: "gh1", linkedAt: NOW }] }, summary, devices: [device()], checkedAt: NOW, ...over });
const banner = (code: RecoveryBannerV1["code"], severity: RecoveryBannerV1["severity"], deadline: number | null, count = 0): RecoveryBannerV1 => ({ code, severity, title: "SERVER", message: "SERVER", actions: [], deadline, offloaded: { count, bytes: count * 1_500_000 } });
/** Static rendering reads a store's first state, so the language is set there. */
const speak = (locale: "en" | "zh") => {
  const { loadedLocales, loadedDictionaries } = useLocaleStore.getState();
  Object.assign(useLocaleStore.getInitialState(), { locale, loadedLocales, loadedDictionaries });
  useLocaleStore.setState({ locale });
};
speak("en");
const view = (state: ProState | null, over: Record<string, unknown> = {}) => renderToStaticMarkup(React.createElement(PlanAccountView, { ...useProStore.getState(), state, now: NOW, ...over }));

test("signed out: free comes first, Pro is one calm card, and an unavailable provider isn't offered", () => {
  const html = view(signedOut());
  assert.ok(html.indexOf("Feynest is free") < html.indexOf("Feynest Pro"));
  assert.match(html, /None of this needs an account/);
  assert.match(html, /Pairing your iPhone and Watch by QR code/);
  assert.match(html, /\$5\/mo/);
  assert.match(html, /60 minutes a month/);
  for (const name of ["Apple", "Google", "GitHub"]) assert.match(html, new RegExp(`Sign in with ${name}`));
  const one = view(signedOut({ providers: { apple: false, google: false, github: true } }));
  assert.doesNotMatch(one, /Sign in with Apple/);
  const none = view(signedOut({ providers: { apple: false, google: false, github: false } }));
  assert.match(none, /Signing in isn&#x27;t available in this version/);
  assert.doesNotMatch(none, /<button/);
});

test("free: one upgrade button and no meters; an open checkout replaces it", () => {
  const html = view(signedIn(summaryOf()));
  assert.match(html, /Upgrade to Feynest Pro \(\$5\/mo\)/);
  assert.match(html, /Free plan/);
  assert.match(html, /Everything on this Mac stays free\. Pro adds:/);
  assert.doesNotMatch(html, /None of this needs an account/, "that line is about the free list, not Pro's");
  assert.doesNotMatch(html, /progressbar|Manage billing/);
  const open = view(signedIn(summaryOf(), { checkout: { expiresAt: NOW + 1000 } }));
  assert.doesNotMatch(open, /Upgrade to Feynest Pro/);
  assert.match(open, /Finish the checkout in your browser/);
  assert.match(open, /Cancel checkout/);
});

test("the page ends with Free and Pro side by side, until there is a plan", () => {
  const cards = (html: string) => html.match(/<section class="st-list pro-offer".*?<\/section>/gs) ?? [];
  const out = cards(view(signedOut()));
  assert.equal(out.length, 2);
  assert.match(out[0], /aria-label="Free".*\$0.*Your own Always-on Host.*None of this needs an account/s);
  assert.match(out[1], /aria-label="Feynest Pro".*\$5\/mo.*Everything in Free, plus.*10 GB.*60 minutes a month.*Get Pro/s);
  assert.doesNotMatch(out[0], /Your plan|<button/);
  const free = cards(view(signedIn(summaryOf())));
  assert.match(free[0], /Your plan/);
  assert.match(free[1], /Get Pro/);
  const paying = cards(view(signedIn(summaryOf(), { checkout: { expiresAt: NOW + 1000 } })));
  assert.doesNotMatch(paying[1], /<button/, "the open checkout has its own buttons");
  assert.equal(cards(view(signedIn(activeSummary()))).length, 0);
});

test("page: Get Pro on the plan card signs in with the only way there is, or goes to the choice", async (t) => {
  const { dom, see, click } = await page(t);
  await see(/Free or Pro/);
  await click("Get Pro");
  assert.match(dom.window.document.activeElement?.textContent ?? "", /^Sign in with/, "several ways: the choice gets the focus");
  await act(async () => useProStore.setState((s) => ({ state: { ...s.state!, providers: { apple: false, google: false, github: true } } })));
  await click("Get Pro");
  await see(/Studio Mac/);
  await click("Get Pro");
  await see(/Finish the checkout in your browser/);
});

test("active: renewal date, voice minutes and the store that bills it", () => {
  const html = view(signedIn(activeSummary({ renewsAt: Date.UTC(2027, 1, 3, 12) })));
  assert.match(html, /tc-chip-ok[^>]*>.*Active/);
  assert.match(html, /Renews Feb 3, 2027 · Billed by Paddle/);
  assert.match(html, /12 \/ 60 min/);
  assert.match(html, /aria-valuenow="20"/);
  assert.match(html, /1\.5 GB of 10 GB/);
  assert.match(html, /Manage billing/);
  assert.doesNotMatch(html, /Upgrade|again/);
  const apple = view(signedIn(activeSummary({ store: "revenuecat_app_store" })));
  assert.match(apple, /Billed by Apple/);
  assert.match(apple, /Manage in the App Store/);
  assert.doesNotMatch(apple, /Manage billing/);
});

test("payment failed: amber in the grace period, red after it, with the deadline and one way to fix it", () => {
  const deadline = NOW + 5 * DAY - 1000;
  const grace = view(signedIn(summaryOf({ status: "grace", store: "paddle", graceEndsAt: deadline, usage: proUsage(), banner: banner("payment_failed_grace", "warning", deadline) })));
  assert.match(grace, /data-pro-notice="payment_failed_grace"[^>]*status-warn-soft/);
  assert.match(grace, /Pro stays on until Jan 15, 2027/);
  assert.match(grace, /5 days left/);
  assert.equal(grace.match(/Update payment method/g)?.length, 1);
  assert.doesNotMatch(grace, /SERVER|Get Feynest Pro again/);
  const off = view(signedIn(summaryOf({ status: "billing_issue", store: "paddle", banner: banner("payment_failed_no_access", "critical", deadline, 2) })));
  assert.match(off, /data-pro-notice="payment_failed_no_access"[^>]*status-err-soft/);
  assert.match(off, /2 artifacts are stored only online \(3 MB\)/);
  assert.match(off, /You can download everything stored online until/);
});

test("cancelled, download window and expired: honest dates, and downloads need no plan", () => {
  const until = NOW + 12 * DAY;
  const cancelled = view(signedIn(summaryOf({ status: "cancelled_active", store: "paddle", accessUntil: until, usage: proUsage(), banner: banner("cancelled_active", "info", until) })));
  assert.match(cancelled, /You won&#x27;t be charged again\. Pro stays on until Jan 22, 2027/);
  assert.match(cancelled, /Get Feynest Pro again/);
  const exporting = view(signedIn(summaryOf({ status: "export_only", store: "paddle", exportUntil: NOW + 90 * DAY, banner: banner("export_window", "warning", NOW + 90 * DAY, 1) })));
  assert.match(exporting, /90 days left/);
  assert.match(exporting, /stays free until Apr 10, 2027\. No plan is needed/);
  assert.match(exporting, /1 artifact is stored only online/);
  const expired = view(signedIn(summaryOf({ status: "expired", store: "paddle", banner: banner("export_window_ended", "info", null) })));
  assert.match(expired, /The 90 days to download have ended/);
  assert.match(expired, /Get Feynest Pro again/);
});

test("refunded but still renewing: the warning offers cancelling, and buying again is hidden", () => {
  const html = view(signedIn(summaryOf({ status: "export_only", store: "paddle", banner: banner("export_window", "info", NOW + DAY) }), { refundedRenewing: { store: "paddle", renewsAt: NOW + 9 * DAY } }));
  assert.match(html, /Refunded, but still set to renew/);
  assert.match(html, /charge you again around Jan 19, 2027/);
  assert.match(html, /Cancel the subscription/);
  assert.doesNotMatch(html, /Get Feynest Pro again/);
});

test("paying twice shows both places to cancel", () => {
  const html = view(signedIn(activeSummary({ banner: banner("duplicate_subscription", "warning", null) })));
  assert.match(html, /You&#x27;re paying for Pro twice/);
  assert.equal(html.match(/Manage billing/g)?.length, 1);
  assert.equal(html.match(/Manage in the App Store/g)?.length, 1);
});

test("billing & receipts: money, refunds, failures and where each receipt is", () => {
  const item = (id: string, over: object) => ({ id, store: "paddle" as const, kind: "renewal" as const, occurredAt: NOW, amountMinor: 500, currency: "USD", receipt: { type: "paddle_invoice_pdf" as const, path: `/v1/billing/receipts/${id}` }, ...over });
  const html = view(signedIn(activeSummary()), {
    history: [item("a", {}), item("b", { kind: "failed_charge", receipt: null }), item("c", { kind: "refund", amountMinor: -500 }), item("d", { store: "revenuecat_app_store", amountMinor: null, currency: null, receipt: { type: "app_store_subscriptions", url: "https://apps.apple.com/account/subscriptions" } })],
    historyCursor: "1:2",
  });
  assert.match(html, /<th scope="col"/);
  assert.match(html, /\$5\.00/);
  assert.match(html, /-\$5\.00/);
  assert.match(html, /status-err-ink[^>]*>Payment failed/);
  assert.match(html, /status-warn-ink[^>]*>Refunded/);
  assert.equal(html.match(/>Invoice</g)?.length, 2);
  assert.match(html, /See receipt/);
  assert.match(html, /Show older/);
  assert.match(view(signedIn(activeSummary()), { historyError: { code: "offline", message: "" } }), /Couldn&#x27;t load your payments/);
  assert.equal(formatMoney(500, "JPY", "en"), "¥500");
  assert.equal(formatMoney(12, "??", "en"), "12 ??");
  assert.deepEqual([0, 999, 1_500_000, 10_000_000_000].map(formatStored), ["0 B", "999 B", "1.5 MB", "10 GB"]);
});

test("devices: only a trusted Mac approves, and this Mac can't remove itself", () => {
  const phone = device({ deviceId: "d2", name: "iPhone", kind: "phone", enrollment: "untrusted", current: false });
  const html = view(signedIn(summaryOf(), { devices: [device(), phone] }));
  assert.match(html, /aria-label="Approve iPhone"/);
  assert.match(html, /aria-label="Remove iPhone"/);
  assert.doesNotMatch(html, /aria-label="Remove Studio Mac"/);
  const state = signedIn(summaryOf(), { devices: [device({ enrollment: "untrusted" }), phone] });
  const waiting = view({ ...state, account: { ...state.account!, enrollment: "untrusted" } });
  assert.match(waiting, /This Mac isn&#x27;t trusted yet/);
  assert.doesNotMatch(waiting, /aria-label="Approve|Add Google/);
});

test("deletion receipt: shown signed out, with Apple's link when Apple keeps charging", () => {
  const html = view(signedOut({ deletion: { receiptId: "del_abc", state: "deleting", requestedAt: NOW, completedAt: null, appStoreSubscription: true } }));
  assert.match(html, /Your account is being deleted/);
  assert.match(html, /del_abc/);
  assert.match(html, /App Store subscription is still running/);
  assert.match(html, /Manage in the App Store/);
  assert.doesNotMatch(html, />Dismiss</);
  assert.match(view(signedOut({ deletion: { receiptId: "del_abc", state: "deleted", requestedAt: NOW, completedAt: NOW, appStoreSubscription: false } })), />Dismiss</);
});

test("words: Chinese covers everything, no dashes or sparkle, and only design tokens", () => {
  const flat = (value: unknown, at = ""): [string, unknown][] => (value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => flat(v, `${at}.${k}`)) : [[at, value]]);
  assert.deepEqual(flat(zh).map(([k]) => k).sort(), flat(en).map(([k]) => k).sort());
  const files = ["src/i18n/pro.en.ts", "src/i18n/pro.zh.ts", "src/components/PlanAccountSettings.tsx", "src/stores/proStore.ts"].map(source);
  for (const text of files) {
    assert.doesNotMatch(text, /[\u2013\u2014]|sparkle|[✦✧✨]/i);
    assert.doesNotMatch(text, /["'[(:]#[0-9a-f]{3,8}\b/i);
  }
  const css = source("src/index.css");
  for (const [, name] of files[2].matchAll(/var\((--[\w-]+)\)/g)) assert.ok(css.includes(`${name}:`), `${name} is defined`);
});

test("Chinese: every plan state reads in Chinese, with only names left in Latin letters", async () => {
  const phone = device({ deviceId: "d2", name: "iPhone", kind: "phone", enrollment: "untrusted", current: false });
  const soon = NOW + 5 * DAY;
  const states: Record<string, ProState> = {
    signedOut: signedOut(),
    noProviders: signedOut({ providers: { apple: false, google: false, github: false } }),
    deleting: signedOut({ deletion: { receiptId: "1", state: "deleting", requestedAt: NOW, completedAt: null, appStoreSubscription: true } }),
    free: signedIn(summaryOf(), { devices: [device(), phone] }),
    checkout: signedIn(summaryOf(), { checkout: { expiresAt: soon } }),
    active: signedIn(activeSummary({ renewsAt: soon })),
    twice: signedIn(activeSummary({ banner: banner("duplicate_subscription", "warning", null) })),
    grace: signedIn(summaryOf({ status: "grace", store: "paddle", graceEndsAt: soon, usage: proUsage(), banner: banner("payment_failed_grace", "warning", soon) })),
    billing_issue: signedIn(summaryOf({ status: "billing_issue", store: "paddle", banner: banner("payment_failed_no_access", "critical", soon, 2) })),
    cancelled: signedIn(summaryOf({ status: "cancelled_active", store: "paddle", accessUntil: soon, usage: proUsage(), banner: banner("cancelled_active", "info", soon) })),
    export_only: signedIn(summaryOf({ status: "export_only", store: "paddle", exportUntil: soon, banner: banner("export_window", "warning", soon, 1) })),
    expired: signedIn(summaryOf({ status: "expired", store: "paddle", banner: banner("export_window_ended", "info", null) })),
    refunded: signedIn(summaryOf({ status: "export_only", store: "paddle" }), { refundedRenewing: { store: "paddle", renewsAt: soon } }),
  };
  const names = /Feynest|Claude|Codex|Pro|Paddle|Apple|Google|GitHub|App|Store|Studio|Mac|iPhone|Watch|QR|Alina|GB|MB|B/g;
  await ensureLocaleLoaded("zh");
  speak("zh");
  try {
    for (const [name, state] of Object.entries(states)) {
      const words = view(state).replace(/<[^>]+>/g, " ").replace(/&[#\w]+;/g, " ").replace(names, "").match(/[A-Za-z]{2,}/g);
      assert.equal(words, null, `${name}: ${words}`);
    }
    assert.match(view(states.active), /使用中/);
    assert.match(view(states.active), /12 \/ 60 分钟/);
  } finally {
    speak("en");
  }
});

// ── The page itself, through the real bridge, IPC and service ───────

/** The `pro` block of preload.ts, run as it is against a registry of the real handlers. */
function bridge(rig: Rig): ProApi {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  registerProIpc({ ipcMain: { handle: (name: string, fn: never) => void handlers.set(name, fn) } as never, service: () => rig.pro, isAppSender: (event) => (event as unknown) === "app" });
  const listeners = new Set<(event: unknown, state: ProState) => void>();
  rig.states.push = (...states) => { for (const s of states) for (const l of listeners) l(null, structuredClone(s)); return 0; };
  const preload = source("electron/preload.ts");
  const from = preload.indexOf("  pro: {\n");
  const block = preload.slice(from + "  pro: ".length, preload.indexOf('satisfies FeynestAPI["pro"]'));
  return vm.runInNewContext(ts.transpile(`(${block})`, { target: ts.ScriptTarget.ES2022 }), {
    Error,
    ipcRenderer: {
      invoke: async (name: string, ...args: unknown[]) => structuredClone(await handlers.get(name)!("app", ...args)),
      on: (_: string, l: never) => listeners.add(l), removeListener: (_: string, l: never) => listeners.delete(l),
    },
  }) as ProApi;
}

async function page(t: TestContext) {
  const rig = await Rig.start();
  const dom = new JSDOM("<!doctype html><div id=root></div>", { url: "http://localhost", pretendToBeVisual: true });
  const saved = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });
  (dom.window as unknown as { feynest: unknown }).feynest = { pro: bridge(rig) };
  useProStore.setState({ state: null, busy: null, error: null, errorFrom: null, history: null, historyCursor: null, historyError: null, confirming: null, loading: false });
  const root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => root.render(React.createElement(PlanAccountSettings)));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, saved);
    await rig.stop();
  });
  const text = () => dom.window.document.body.textContent ?? "";
  const wait = async (what: () => boolean) => {
    const end = Date.now() + 3_000;
    while (!what()) {
      if (Date.now() > end) assert.fail(`Gave up waiting for ${what}`);
      await act(() => new Promise((r) => setTimeout(r, 5)));
    }
  };
  const see = async (what: RegExp, gone = false) => {
    const end = Date.now() + 3_000;
    while (what.test(text()) === gone) {
      if (Date.now() > end) assert.fail(`${gone ? "Still" : "Never"} showed ${what}:\n${text()}`);
      await act(() => new Promise((r) => setTimeout(r, 5)));
    }
  };
  const click = async (name: string) => {
    const scope = dom.window.document.querySelector('[role="dialog"]') ?? dom.window.document.body;
    const find = () => [...scope.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name && !b.disabled);
    const end = Date.now() + 3_000;
    while (!find()) {
      if (Date.now() > end) assert.fail(`No button "${name}" in:\n${scope.textContent}`);
      await act(() => new Promise((r) => setTimeout(r, 5)));
    }
    await act(async () => find()!.click());
  };
  return { rig, dom, text, wait, see, click };
}

test("page: sign in, upgrade, see the plan turn on, and open an invoice", async (t) => {
  const { rig, wait, see, click, text } = await page(t);
  await see(/Feynest is free/);
  await click("Sign in with GitHub");
  await see(/Free plan/);
  await see(/Studio Mac/);
  assert.doesNotMatch(text(), /Billing & receipts/, "nothing to list yet");
  await click("Upgrade to Feynest Pro ($5/mo)");
  await see(/Finish the checkout in your browser/);
  rig.cloud.summary = activeSummary();
  rig.cloud.grants = [grantOf()];
  rig.cloud.history = [{ id: "ch_1", store: "paddle", kind: "purchase", occurredAt: NOW, amountMinor: 500, currency: "USD", receipt: { type: "paddle_invoice_pdf", path: "/v1/billing/receipts/ch_1" } }];
  await see(/12 \/ 60 min/);
  await see(/\$5\.00/);
  await click("Invoice, Jan 10, 2027");
  await click("Manage billing");
  await wait(() => rig.opened.length === 4);
  assert.deepEqual(rig.opened.slice(-2), ["https://invoices.example/ch_1.pdf", "https://portal.example/c"]);
});

test("page: coming back to Feynest picks up a fixed payment", async (t) => {
  const { rig, dom, wait, see, click } = await page(t);
  rig.cloud.summary = summaryOf({ status: "grace", store: "paddle", graceEndsAt: Date.now() + 5 * DAY, usage: proUsage(), banner: banner("payment_failed_grace", "warning", Date.now() + 5 * DAY) });
  rig.cloud.grants = [grantOf({ status: "grace" })];
  await click("Sign in with Google");
  await see(/Your last payment failed/);
  await click("Update payment method");
  await wait(() => rig.opened.at(-1) === "https://portal.example/s/card");
  rig.cloud.summary = activeSummary();
  await act(async () => void dom.window.dispatchEvent(new dom.window.Event("focus")));
  await see(/Your last payment failed/, true);
});

test("page: deleting takes two confirmations and a fresh sign-in, then shows the receipt", async (t) => {
  const { rig, see, click, text } = await page(t);
  rig.cloud.onlyInCloud = 2;
  rig.cloud.appStore = true;
  await click("Sign in with GitHub");
  await see(/Studio Mac/);
  rig.cloud.unfresh();
  await click("Delete account");
  await see(/2 of them have no copy on this Mac/);
  assert.match(text(), /App Store subscription keeps charging you/);
  await click("Continue");
  await see(/2 artifacts with no other copy go too/);
  assert.equal(rig.cloud.sent("/v1/account/delete").length, 0);
  await click("Cancel");
  await see(/Delete it for good/, true);
  assert.equal(rig.cloud.sent("/v1/account/delete").length, 0);

  await click("Delete account");
  await click("Continue");
  await click("Delete my account");
  await see(/Confirm it's you/);
  assert.ok(rig.cloud.accounts.size, "nothing is gone yet");
  await click("Continue with GitHub");
  await see(/del_abc123/);
  assert.match(text(), /Your account is being deleted/);
  assert.match(text(), /Feynest is free/);
  assert.equal(rig.cloud.accounts.size, 0);
});

test("page: cancelling the identity check drops what was waiting on it", async (t) => {
  const { rig, see, click } = await page(t);
  await click("Sign in with GitHub");
  await see(/Studio Mac/);
  rig.cloud.unfresh();
  await click("Delete account");
  await click("Continue");
  await click("Delete my account");
  await see(/Confirm it's you/);
  rig.browser = async () => {};
  await click("Continue with GitHub");
  await see(/Finish signing in with GitHub/);
  await click("Cancel");
  await see(/Confirm it's you/);
  await click("Cancel");
  await see(/Confirm it's you/, true);
  assert.equal(rig.cloud.accounts.size, 1);
  assert.equal(rig.cloud.sent("/v1/account/delete").length, 1);
});

test("page: approve and remove a device, and an outage says so without clearing the page", async (t) => {
  const { rig, dom, wait, see, click, text } = await page(t);
  await click("Sign in with GitHub");
  await see(/Studio Mac/);
  rig.cloud.addDevice("iPhone");
  await act(async () => void dom.window.dispatchEvent(new dom.window.Event("focus")));
  await see(/Waiting for approval/);
  await click("Approve iPhone");
  await click("Approve");
  await see(/Waiting for approval/, true);
  await click("Remove iPhone");
  assert.match(text(), /that pairing stays/);
  await click("Remove");
  await wait(() => !dom.window.document.querySelector('[aria-label="Remove iPhone"]'));

  rig.cloud.next.set("/v1/devices", (res) => res.destroy());
  await act(async () => void dom.window.dispatchEvent(new dom.window.Event("focus")));
  await see(/Couldn't reach the Feynest cloud/);
  assert.match(text(), /Studio Mac/);
  await click("Try again");
  await see(/Couldn't reach the Feynest cloud/, true);
});
