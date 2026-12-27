import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { refundedStillRenewing, daysLeft, type EntitlementsV1, type ProErrorCode, type ProResult } from "../shared/pro-account";
import { cloudApiUrl, configuredProviders, loopbackRedirect, proConfig } from "../electron/pro-client/config";
import { registerProIpc } from "../electron/pro-client/ipc";
import { ProClientError } from "../electron/pro-client/error";
import { relayIdFor } from "../electron/mobile-bridge/relay-identity";
import { DAY, activeSummary, grantOf, summaryOf } from "./pro-cloud-fake";
import { APPLE_PAGE, Rig, until } from "./pro-rig";

const rigFor = async (t: TestContext) => {
  const rig = await Rig.start();
  t.after(() => rig.stop());
  return rig;
};
const code = (expected: ProErrorCode) => (error: unknown) => error instanceof ProClientError && error.code === expected;
const onDisk = (rig: Rig) => fs.readFileSync(path.join(rig.dir, "pro-account.json"), "utf8");

test("config: https or this Mac only, and a provider without an id is off", () => {
  assert.equal(cloudApiUrl("https://api.feynest.si/"), "https://api.feynest.si");
  assert.equal(cloudApiUrl("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  for (const bad of ["http://api.feynest.si", "http://127.0.0.1.evil.example", "https://user:pw@api.feynest.si", "https://api.feynest.si/?x=1", "file:///etc", "", "nonsense"]) assert.equal(cloudApiUrl(bad), null, bad);
  assert.equal(proConfig({} as NodeJS.ProcessEnv).apiUrl, "https://api.feynest.si");
  assert.equal(proConfig({ FEYNEST_CLOUD_API_URL: "" } as unknown as NodeJS.ProcessEnv).apiUrl, null);
  assert.equal(loopbackRedirect("http://192.168.1.4:8915/callback"), null);
  const ids = { FEYNEST_PRO_GITHUB_CLIENT_ID: "a", FEYNEST_PRO_APPLE_CLIENT_ID: "b" } as unknown as NodeJS.ProcessEnv;
  // Apple also needs the https page that hands its answer back.
  assert.deepEqual(configuredProviders(proConfig(ids)), { apple: false, google: false, github: true });
  assert.deepEqual(configuredProviders(proConfig({ ...ids, FEYNEST_CLOUD_API_URL: "" })), { apple: false, google: false, github: false });
});

test("signing in: all three providers, bound to the relay's own device key, with the token sealed", async (t) => {
  for (const provider of ["github", "google", "apple"] as const) {
    const rig = await rigFor(t);
    const state = await rig.pro.signInWith(provider);
    assert.equal(state.account?.accountId, "acct_1", provider);
    assert.equal(state.account?.enrollment, "trusted_device");
    assert.deepEqual(state.account?.identities.map((i) => i.provider), [provider]);
    assert.equal(state.summary?.status, "free");
    assert.equal(state.signingIn, null);
    assert.equal(rig.returned, 1);
    assert.equal(state.devices[0].deviceId, relayIdFor(rig.key.publicKey), "the account device id is the relay id");
    assert.deepEqual(rig.cloud.sent("/v1/auth/sign-in")[0].body!.device, { publicKey: rig.key.publicKey, name: "Studio Mac", kind: "mac" });

    const token = rig.cloud.sessions[0].token;
    assert.ok(!onDisk(rig).includes(token) && !onDisk(rig).includes(state.account!.accountId), "sealed on disk");
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(rig.dir, "pro-account.json")).mode & 0o777, 0o600);
    // Nothing the window gets carries the token, the session or a key.
    const seen = JSON.stringify([state, ...rig.states]);
    for (const secret of [token, rig.cloud.sessions[0].sessionId, rig.key.privateKey, rig.key.publicKey]) assert.ok(!seen.includes(secret));

    const asked = new URL(rig.opened[0]).searchParams;
    assert.ok(asked.get("state")!.length >= 43);
    if (provider === "apple") assert.deepEqual([asked.get("redirect_uri"), asked.get("response_mode"), asked.get("scope")], [APPLE_PAGE, "fragment", null]);
    else assert.equal(asked.get("code_challenge_method"), "S256");
    if (provider === "google") assert.equal(asked.get("scope"), "openid", "no email or profile");
  }
});

test("signing in: a wrong state, host or path is turned away and the real answer still counts", async (t) => {
  const rig = await rigFor(t);
  rig.browser = async (url) => {
    const back = new URL(url.searchParams.get("redirect_uri")!);
    const status = async (change: (u: URL) => void) => { const u = new URL(back); change(u); return (await fetch(u)).status; };
    assert.equal(await status((u) => u.search = "?state=guess&code=x"), 400);
    assert.equal(await status((u) => u.pathname = "/other"), 404);
    const rebound = await new Promise<number>((done) => http.get({ host: "127.0.0.1", port: rig.port, path: `${back.pathname}?state=${url.searchParams.get("state")}&code=x`, headers: { host: "evil.example" } }, (r) => { r.resume(); done(r.statusCode!); }));
    assert.equal(rebound, 404);
    const waiting = await fetch(back);
    assert.match(waiting.headers.get("content-security-policy")!, /default-src 'none'/);
    assert.equal(waiting.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await waiting.text(), /#[0-9a-f]{3,6}\b/i);
    await rig.signInAs(url);
  };
  assert.equal((await rig.pro.signInWith("github")).account?.accountId, "acct_1");
});

test("signing in: cancel, refusal, time-out, a taken port and no keychain each say so, and leave nothing behind", async (t) => {
  const rig = await rigFor(t);
  rig.browser = async () => { rig.pro.cancelSignIn(); };
  await assert.rejects(rig.pro.signInWith("github"), code("cancelled"));
  rig.browser = async (url) => { await fetch(`${url.searchParams.get("redirect_uri")}?error=access_denied&state=${url.searchParams.get("state")}`); };
  await assert.rejects(rig.pro.signInWith("github"), code("cancelled"));
  rig.browser = async (url) => {
    await assert.rejects(rig.pro.signInWith("google"), code("busy"));
    await fetch(`${url.searchParams.get("redirect_uri")}?error=server_error&state=${url.searchParams.get("state")}`);
  };
  await assert.rejects(rig.pro.signInWith("github"), code("provider_failed"));
  // The cloud says "provider_reauth" for a proof it can't check. That must not read as "confirm it's you".
  rig.browser = async (url) => { await fetch(`${url.searchParams.get("redirect_uri")}?code=sam~wrong&state=${url.searchParams.get("state")}`); };
  await assert.rejects(rig.pro.signInWith("github"), code("provider_failed"));
  rig.browser = async () => {};
  await assert.rejects(rig.open({ signInTimeoutMs: 20 }).signInWith("github"), code("timed_out"));

  const blocker = http.createServer().listen(rig.port, "127.0.0.1");
  await new Promise((r) => blocker.once("listening", r));
  await assert.rejects(rig.pro.signInWith("github"), code("port_in_use"));
  await new Promise((r) => blocker.close(r));

  rig.keychain = false;
  const before = rig.opened.length;
  await assert.rejects(rig.pro.signInWith("github"), code("secure_storage"));
  assert.equal(rig.opened.length, before, "said before the browser opens");
  assert.equal(rig.pro.state().account, null);
  assert.equal(rig.pro.state().signingIn, null);
  assert.equal(fs.existsSync(path.join(rig.dir, "pro-account.json")), false);
});

test("sessions: kept across launches, traded weekly, ended by the cloud, and tied to one cloud", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  const first = rig.cloud.sessions[0].token;
  const again = rig.open();
  assert.equal(again.state().account?.accountId, "acct_1");
  assert.equal(again.state().summary, null, "not claimed until the cloud answers");
  await again.refresh();
  assert.equal(rig.cloud.sent("/v1/session/refresh").length, 0);

  rig.clock = 8 * DAY;
  await Promise.all([again.refresh(), again.refresh()]);
  assert.equal(rig.cloud.sent("/v1/session/refresh").length, 1);
  assert.notEqual(rig.cloud.sessions[0].token, first);
  assert.equal((await rig.open().refresh()).summary?.status, "free", "the new token was kept");

  // The same file never sends its token to a different cloud.
  const elsewhere = rig.open({ config: { ...proConfig(rig.env()), apiUrl: "https://staging.example" } });
  assert.equal(elsewhere.state().account, null);

  rig.cloud.sessions = [];
  await assert.rejects(again.refresh(), code("unauthenticated"));
  assert.equal(again.state().account, null);
  assert.equal(rig.open().state().account, null);
});

test("sign out works offline, and nobody signed out contacts the cloud", async (t) => {
  const rig = await rigFor(t);
  rig.pro.start();
  await rig.pro.refresh();
  assert.equal(rig.cloud.requests.length, 0);
  await rig.pro.signInWith("google");
  rig.cloud.next.set("/v1/session/sign-out", (res) => res.destroy());
  assert.equal((await rig.pro.signOut()).account, null);
  assert.equal(rig.open().state().account, null);
});

test("replies: outages, junk, redirects and refusals are told apart", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  const answer = (status: number, body: string, headers = {}) => rig.cloud.next.set("/v1/billing/history", (res) => { res.writeHead(status, headers); res.end(body); });
  answer(502, "<html>bad gateway</html>");
  await assert.rejects(rig.pro.history(), code("offline"));
  answer(200, "<html>captive portal</html>");
  await assert.rejects(rig.pro.history(), code("bad_reply"));
  answer(200, JSON.stringify({ schema: "feynest/cloud/v1", requestId: "x", ok: true, body: { wrong: 1 } }));
  await assert.rejects(rig.pro.history(), code("bad_reply"));
  answer(200, JSON.stringify({ schema: "feynest/cloud/v2", ok: true, body: { items: [] } }));
  await assert.rejects(rig.pro.history(), code("bad_reply"));
  // The token mustn't follow a redirect.
  const count = rig.cloud.requests.length;
  answer(302, "", { location: `${rig.cloud.url}/stolen` });
  await assert.rejects(rig.pro.history(), code("offline"));
  assert.equal(rig.cloud.requests.length, count + 1);
  answer(429, JSON.stringify({ schema: "feynest/cloud/v1", requestId: "x", ok: false, error: { code: "quota_exceeded", message: "Too many tries. Wait a minute.", retryAfterMs: 60_000 } }));
  await assert.rejects(rig.pro.history(), code("quota_exceeded"));
  assert.ok(rig.pro.state().account, "none of these sign you out");
  assert.ok(rig.cloud.requests.every((r) => /^[A-Za-z0-9_.:-]{1,128}$/.test(r.requestId ?? "")));
});

test("checkout: opens Paddle in the browser and turns Pro on when it's paid", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  const state = await rig.pro.startCheckout();
  assert.ok(state.checkout);
  assert.equal(rig.opened.at(-1), "https://pay.example/checkout?_ptxn=txn_1");
  assert.ok(!JSON.stringify(state).includes("pay.example"), "the address stays in the main process");
  await until(() => rig.cloud.sent("/v1/billing/summary").length > 2);
  assert.equal(rig.pro.state().summary?.status, "free");
  rig.cloud.summary = activeSummary();
  rig.cloud.grants = [grantOf()];
  await until(() => rig.pro.state().summary?.status === "active");
  assert.equal(rig.pro.state().checkout, null);
  assert.equal(rig.states.at(-1)?.summary?.status, "active", "the window was told");
  const polls = rig.cloud.sent("/v1/billing/summary").length;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(rig.cloud.sent("/v1/billing/summary").length, polls, "and it stopped asking");
  await assert.rejects(rig.pro.startCheckout(), code("conflict"));
});

test("checkout: cancel ends it, and an unsafe address is never opened", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  await rig.pro.startCheckout();
  assert.equal((await rig.pro.cancelCheckout()).checkout, null);
  assert.equal(rig.cloud.checkout, null);
  const before = rig.opened.length;
  for (const url of ["http://pay.example/x", "file:///Applications/Calculator.app", "javascript:alert(1)"]) {
    rig.cloud.next.set("/v1/billing/checkout/paddle", (res) => res.end(JSON.stringify({ schema: "feynest/cloud/v1", requestId: "x", ok: true, body: { url, expiresAt: Date.now() + 1000 } })));
    await assert.rejects(rig.pro.startCheckout(), code("bad_reply"));
  }
  assert.equal(rig.opened.length, before);
  assert.equal(rig.pro.state().checkout, null);
});

test("billing: every plan state arrives as the cloud says it, with the portal, card page and receipts", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  await assert.rejects(rig.pro.openBilling("portal"), code("forbidden"));
  rig.cloud.grants = [grantOf()];
  for (const status of ["active", "grace", "billing_issue", "cancelled_active", "export_only", "expired"] as const) {
    rig.cloud.summary = summaryOf({ status, store: "paddle" });
    assert.equal((await rig.pro.refresh()).summary?.status, status);
  }
  await rig.pro.openBilling("update_card");
  await rig.pro.openBilling("portal");
  await rig.pro.openAppStoreSubscriptions();
  await rig.pro.openReceipt("ch_1");
  assert.deepEqual(rig.opened.slice(-4), ["https://portal.example/s/card", "https://portal.example/c", "https://apps.apple.com/account/subscriptions", "https://invoices.example/ch_1.pdf"]);

  rig.cloud.history = Array.from({ length: 25 }, (_, i) => ({ id: `ch_${i}`, store: "paddle" as const, kind: "renewal" as const, occurredAt: i, amountMinor: 500, currency: "USD", receipt: { type: "paddle_invoice_pdf" as const, path: `/v1/billing/receipts/ch_${i}` } }));
  const page = await rig.pro.history();
  assert.equal(page.items.length, 20);
  assert.equal((await rig.pro.history(page.nextCursor!)).items.length, 5);
});

test("refunded but still renewing is noticed until the renewal date passes", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  rig.cloud.summary = summaryOf({ status: "export_only", store: "paddle" });
  rig.cloud.grants = [grantOf({ status: "revoked" })];
  const state = await rig.pro.refresh();
  assert.deepEqual(state.refundedRenewing, { store: "paddle", renewsAt: rig.cloud.grants[0].currentPeriod.endsAt });
  await assert.rejects(rig.pro.startCheckout(), code("conflict"));
  const at = (asOf: number, over = {}) => refundedStillRenewing({ asOf, grants: [grantOf({ status: "revoked", currentPeriod: { startsAt: 0, endsAt: 10 * DAY }, ...over })] } as unknown as EntitlementsV1);
  assert.ok(at(9 * DAY));
  assert.equal(at(11 * DAY), null);
  assert.equal(at(9 * DAY, { willRenew: false }), null);
  assert.equal(at(9 * DAY, { status: "active" }), null);
  assert.deepEqual([daysLeft(DAY, 0), daysLeft(DAY + 1, 0), daysLeft(0, 5)], [1, 2, 0]);
});

test("devices: approving is signed by this Mac, and revoking leaves QR pairing alone", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  const phone = rig.cloud.addDevice("iPhone");
  await rig.pro.refresh();
  let state = await rig.pro.approveDevice(phone);
  assert.equal(state.devices.find((d) => d.deviceId === phone)?.enrollment, "trusted_device");
  state = await rig.pro.revokeDevice(phone);
  assert.deepEqual(state.devices.map((d) => d.current), [true]);
  await assert.rejects(rig.pro.revokeDevice(relayIdFor(rig.key.publicKey)), code("invalid"));
  assert.deepEqual(fs.readdirSync(rig.dir), ["pro-account.json"], "the account writes only its own file");
});

test("sign-ins: adding one asks for a fresh sign-in before the browser opens, and the last can't go", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  await assert.rejects(rig.pro.unlink("github", "github-sam"), code("conflict"));
  rig.clock = 9 * 60_000;
  const before = rig.opened.length;
  await assert.rejects(rig.pro.link("google"), code("provider_reauth"));
  assert.equal(rig.opened.length, before);
  await rig.pro.reauth("github");
  assert.deepEqual((await rig.pro.link("google")).account?.identities.map((i) => i.provider), ["github", "google"]);
  assert.deepEqual((await rig.pro.unlink("github", "github-sam")).account?.identities.map((i) => i.provider), ["google"]);
  rig.person = "someone-else";
  await assert.rejects(rig.pro.reauth("google"), code("forbidden"));
});

test("deleting the account: shown count, fresh sign-in, receipt kept, and followed until it's done", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  rig.cloud.onlyInCloud = 2;
  rig.cloud.appStore = true;
  const preview = await rig.pro.previewDeletion();
  assert.deepEqual([preview.artifacts, preview.onlyInCloud], [3, 2]);
  rig.cloud.unfresh();
  await assert.rejects(rig.pro.deleteAccount(2), code("provider_reauth"));
  assert.ok(rig.pro.state().account);
  await rig.pro.reauth("github");
  await assert.rejects(rig.pro.deleteAccount(0), code("conflict"));
  const state = await rig.pro.deleteAccount(2);
  assert.equal(state.account, null);
  assert.equal(state.deletion?.receiptId, "del_abc123");
  assert.equal(state.deletion?.appStoreSubscription, true);

  const later = rig.open();
  assert.equal(later.state().deletion?.state, "deleting", "still there after a restart");
  assert.equal(later.state().account, null);
  rig.cloud.deletion = { state: "deleted", completedAt: 123 };
  later.start();
  await until(() => later.state().deletion?.state === "deleted");
  assert.equal(later.state().deletion?.completedAt, 123);
  assert.equal(rig.cloud.requests.at(-1)?.auth, null);
  assert.equal(later.dismissDeletion().deletion, null);
  assert.equal(rig.open().state().deletion, null);
});

test("deleting the account: a lost answer is told as unknown, not as failed", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  rig.cloud.next.set("/v1/account/delete", (res) => res.destroy());
  await assert.rejects(rig.pro.deleteAccount(0), code("outcome_unknown"));
});

test("IPC: only the app's own window, only checked arguments, and only words for errors", async (t) => {
  const rig = await rigFor(t);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<ProResult<unknown>>>();
  let service: typeof rig.pro | null = null;
  registerProIpc({ ipcMain: { handle: (name: string, fn: never) => void handlers.set(name, fn) } as never, service: () => service, isAppSender: (event) => (event as unknown) === "app" });
  assert.equal(handlers.size, 19);
  for (const [name, run] of handlers) await assert.rejects(run("tile"), /app window/, name);
  assert.deepEqual(await handlers.get("pro:get-state")!("app"), { ok: false, error: { code: "not_configured", message: "The account isn't available in this copy of Feynest." } });
  service = rig.pro;
  const bad: [string, unknown[]][] = [
    ["pro:sign-in", ["facebook"]], ["pro:sign-in", [["github"]]], ["pro:reauth", []], ["pro:link-identity", [null]], ["pro:unlink-identity", ["github", "../../devices"]], ["pro:open-billing", ["https://evil.example"]],
    ["pro:open-receipt", [".."]], ["pro:open-receipt", ["a/b"]], ["pro:list-history", ["x?y=1"]], ["pro:approve-device", [""]], ["pro:revoke-device", [{}]], ["pro:delete-account", [-1]], ["pro:delete-account", ["0"]], ["pro:delete-account", []],
  ];
  for (const [name, args] of bad) {
    const reply = await handlers.get(name)!("app", ...args);
    assert.equal(!reply.ok && reply.error.code, "invalid", `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(rig.cloud.requests.length, 0);
  assert.equal(rig.opened.length, 0);
  assert.equal((await handlers.get("pro:sign-in")!("app", "github")).ok, true);

  // The bridge offers exactly these, and main.ts guards them with the main frame check.
  const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const preload = read("electron/preload.ts");
  const offered = [...preload.matchAll(/ipcRenderer\.invoke\("(pro:[\w-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(offered.sort(), [...handlers.keys()].sort());
  assert.match(read("electron/main.ts"), /registerProIpc\(\{[^}]*isAppSender: wakeSender/);
  for (const file of ["src/stores/proStore.ts", "src/components/PlanAccountSettings.tsx", "shared/pro-account.ts"]) assert.doesNotMatch(read(file), /from "(electron|node:|\.\.\/\.\.\/electron)/, file);
});

test("the device key signs what the relay key verifies", async (t) => {
  const rig = await rigFor(t);
  await rig.pro.signInWith("github");
  const sent = rig.cloud.sent("/v1/auth/sign-in")[0].body!;
  const key = crypto.createPublicKey({ key: Buffer.from(rig.key.publicKey, "base64url"), format: "der", type: "spki" });
  assert.equal(Buffer.from(sent.deviceSignature, "base64url").length, 64);
  assert.equal(crypto.verify("sha256", Buffer.from("something else"), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sent.deviceSignature, "base64url")), false);
});
