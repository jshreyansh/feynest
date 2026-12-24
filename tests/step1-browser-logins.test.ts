import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  extractExactOriginSite,
  isChromeManagedSignInHost,
  normalizeLoginSiteInput,
} from "../shared/browser-logins";
import {
  FeynestLoginStore,
  PendingSaveOfferStore,
} from "../electron/browser-logins";
import {
  chromeLoginSelectionKey,
  decryptChromiumPassword,
  importSelectedChromeLogins,
  previewChromeLogins,
} from "../electron/browser-chrome-logins";
import { deriveMacChromiumKey } from "../electron/browser-profile-import";
import { BrowserService, type Driver, type GuestPage } from "../electron/browser-service";
import { validateBrowserActionRequest } from "../shared/browser-controller";
import type { SecretCipher } from "../electron/harness-profiles";
import type { BrowserActionEntry } from "../shared/browser-action-log";
import type { BrowserAsk } from "../shared/browser-permission";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeCipher(available = true): SecretCipher {
  return {
    isAvailable: () => available,
    encrypt: (plaintext: string) => Buffer.from(`ENC::${plaintext}`, "utf8").toString("base64"),
    decrypt: (b64: string) => {
      const raw = Buffer.from(b64, "base64").toString("utf8");
      if (!raw.startsWith("ENC::")) throw new Error("bad ciphertext");
      return raw.slice(5);
    },
  };
}

function encryptMacChromiumV10(plaintext: string, key: Buffer): string {
  const iv = Buffer.alloc(16, 0x20);
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  const out = Buffer.concat([Buffer.from("v10", "ascii"), cipher.update(plaintext, "utf8"), cipher.final()]);
  return out.toString("hex");
}

test("extractExactOriginSite and normalizeLoginSiteInput enforce HTTPS/localhost and exact hosts", () => {
  assert.deepEqual(extractExactOriginSite("https://Vercel.com/login?next=/dash"), {
    site: "vercel.com",
    isLocalhost: false,
  });
  assert.deepEqual(extractExactOriginSite("https://app.vercel.com:8443/login"), {
    site: "app.vercel.com:8443",
    isLocalhost: false,
  });
  assert.deepEqual(extractExactOriginSite("http://localhost:3000/login"), {
    site: "localhost:3000",
    isLocalhost: true,
  });
  assert.deepEqual(extractExactOriginSite("http://127.0.0.1:8080/auth"), {
    site: "127.0.0.1:8080",
    isLocalhost: true,
  });
  // Reject non-localhost HTTP, non-web schemes, userinfo tricks, and wildcards.
  assert.equal(extractExactOriginSite("http://vercel.com/login"), null);
  assert.equal(extractExactOriginSite("file:///etc/passwd"), null);
  assert.equal(extractExactOriginSite("javascript:alert(1)"), null);
  assert.equal(extractExactOriginSite("https://vercel.com@evil.com/login"), null);
  assert.equal(normalizeLoginSiteInput("*.vercel.com"), null);
  assert.equal(normalizeLoginSiteInput("vercel.com"), "vercel.com");
  assert.equal(normalizeLoginSiteInput("localhost:5173"), "localhost:5173");

  assert.equal(isChromeManagedSignInHost("accounts.google.com"), true);
  assert.equal(isChromeManagedSignInHost("login.microsoftonline.com"), true);
  assert.equal(isChromeManagedSignInHost("vercel.com"), false);
});

test("FeynestLoginStore encrypts at rest (0600), enforces profile/workdesk/money-site rules, and gates reveal behind auth", async () => {
  const dir = makeTempDir("feynest-step1-store-");
  try {
    // Refuses to save when secure storage is unavailable.
    const unavailable = new FeynestLoginStore({ baseDir: dir, cipher: makeFakeCipher(false) });
    assert.throws(
      () => unavailable.save({ identityId: "work", site: "vercel.com", username: "a@work.com", password: "secret" }),
      /Secure storage is unavailable/,
    );

    const store = new FeynestLoginStore({ baseDir: dir, cipher: makeFakeCipher(true) });
    const SECRET_PW = "TopSecret_Vault_PW_4491!";
    const saved = store.save({
      identityId: "work",
      site: "https://vercel.com/login",
      username: "dev@work.com",
      password: SECRET_PW,
      label: "Work Deploy",
      workdeskIds: ["desk-work"],
    });
    assert.equal(saved.site, "vercel.com");
    assert.equal((saved as unknown as Record<string, unknown>).password, undefined);
    assert.equal((saved as unknown as Record<string, unknown>).encryptedPassword, undefined);

    const diskPath = path.join(dir, "browser-logins.enc");
    const rawDisk = fs.readFileSync(diskPath, "utf8");
    assert.equal(rawDisk.includes(SECRET_PW), false);
    assert.equal(fs.statSync(diskPath).mode & 0o777, 0o600);

    // Profile isolation + workdesk isolation + exact host isolation.
    assert.equal(store.listForAgent({ identityId: "work", pageUrl: "https://vercel.com/login", workdeskId: "desk-work" }).logins.length, 1);
    assert.equal(store.listForAgent({ identityId: "personal", pageUrl: "https://vercel.com/login", workdeskId: "desk-work" }).logins.length, 0);
    assert.equal(store.listForAgent({ identityId: "work", pageUrl: "https://vercel.com/login", workdeskId: "desk-other" }).logins.length, 0);
    assert.equal(store.listForAgent({ identityId: "work", pageUrl: "https://vercel.com.evil.com/login", workdeskId: "desk-work" }).logins.length, 0);
    assert.equal(store.listForAgent({ identityId: "work", pageUrl: "https://app.vercel.com/login", workdeskId: "desk-work" }).logins.length, 0);
    assert.equal(store.listForAgent({ identityId: "work", pageUrl: "http://vercel.com/login", workdeskId: "desk-work" }).logins.length, 0);

    // Money sites (including .bank TLD) always enforce always_touch_id regardless of stored policy.
    const bank = store.save({
      identityId: "personal",
      site: "chase.com",
      username: "me@home.com",
      password: "BankPassword_999!",
      askPolicy: "ask",
    });
    assert.equal(bank.moneySite, true);
    assert.equal(bank.effectivePolicy, "always_touch_id");

    const dotBank = store.save({
      identityId: "personal",
      site: "first.bank",
      username: "me@first.bank",
      password: "DotBankPassword_123!",
      askPolicy: "ask",
    });
    assert.equal(dotBank.moneySite, true);
    assert.equal(dotBank.effectivePolicy, "always_touch_id");

    // Duplicate (identityId, site, username) collision on edit is rejected.
    const second = store.save({
      identityId: "work",
      site: "vercel.com",
      username: "other@work.com",
      password: "OtherPassword_123!",
    });
    assert.throws(
      () => store.save({ id: second.id, identityId: "work", site: "vercel.com", username: "dev@work.com" }),
      /already exists/,
    );

    // Reveal requires explicit auth approval.
    await assert.rejects(() => store.revealSecret(saved.id, async () => false), /cancelled/);
    const revealed = await store.revealSecret(saved.id, async () => true);
    assert.equal(revealed, SECRET_PW);

    // PendingSaveOfferStore strips password from public offer and respects TTL.
    let now = 1_000_000;
    const offers = new PendingSaveOfferStore(() => now);
    const pub = offers.offer({
      cardId: "card-1",
      identityId: "work",
      site: "example.com",
      username: "u@example.com",
      password: "OfferSecret_123",
    });
    assert.equal(JSON.stringify(pub).includes("OfferSecret_123"), false);
    const taken = offers.take(pub.offerId);
    assert.equal(taken?.password, "OfferSecret_123");
    assert.equal(offers.take(pub.offerId), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Chrome opt-in password import previews without Keychain and imports only checked sites", async () => {
  const dir = makeTempDir("feynest-step1-chrome-");
  try {
    const chromeRoot = path.join(dir, "Chrome");
    fs.mkdirSync(path.join(chromeRoot, "Default"), { recursive: true });
    fs.writeFileSync(path.join(chromeRoot, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Personal" } } } }));
    fs.writeFileSync(path.join(chromeRoot, "Default", "Preferences"), "{}");
    fs.writeFileSync(path.join(chromeRoot, "Default", "Login Data"), "stub");

    const chromeMaster = "fake-chrome-safe-storage-secret";
    const keyBuf = deriveMacChromiumKey(chromeMaster);
    const fakeRows = [
      {
        origin_url: "https://vercel.com/login",
        username_value: "alice@example.com",
        password_value_hex: encryptMacChromiumV10("VercelPw_777!", keyBuf),
      },
      {
        origin_url: "https://linear.app/login",
        username_value: "alice@example.com",
        password_value_hex: encryptMacChromiumV10("LinearPw_888!", keyBuf),
      },
      {
        origin_url: "https://appbound.example.com/login",
        username_value: "bob@example.com",
        password_value_hex: Buffer.from("v20-unsupported-blob", "ascii").toString("hex"),
      },
      {
        origin_url: "http://insecure.example.com/login",
        username_value: "nope@example.com",
        password_value_hex: encryptMacChromiumV10("ShouldBeSkipped", keyBuf),
      },
    ];

    assert.equal(decryptChromiumPassword(fakeRows[0].password_value_hex, keyBuf), "VercelPw_777!");

    let keychainCalls = 0;
    const preview = await previewChromeLogins("Default", {
      chromeRoot,
      readLoginRows: async () => fakeRows,
      readChromeSafeStoragePassword: async () => {
        keychainCalls += 1;
        return chromeMaster;
      },
    });
    // Preview NEVER prompts Keychain and NEVER includes passwords or HTTP-only sites.
    assert.equal(keychainCalls, 0);
    assert.equal(preview.length, 3);
    assert.equal(JSON.stringify(preview).includes("VercelPw_777!"), false);
    assert.equal(preview.some((p) => p.site === "insecure.example.com"), false);

    const store = new FeynestLoginStore({ baseDir: dir, cipher: makeFakeCipher(true) });

    // Selecting ONLY a v20 app-bound row never prompts Keychain.
    let v20KeychainCalls = 0;
    const v20Only = await importSelectedChromeLogins({
      chromeProfileId: "Default",
      targetIdentityId: "work",
      selectedKeys: [chromeLoginSelectionKey("appbound.example.com", "bob@example.com")],
      store,
      deps: {
        chromeRoot,
        readLoginRows: async () => fakeRows,
        readChromeSafeStoragePassword: async () => {
          v20KeychainCalls += 1;
          return chromeMaster;
        },
      },
    });
    assert.equal(v20KeychainCalls, 0);
    assert.equal(v20Only.imported, 0);
    assert.equal(v20Only.unsupported, 1);

    // Import ONLY vercel.com + appbound.example.com (leave linear.app unchecked!).
    const result = await importSelectedChromeLogins({
      chromeProfileId: "Default",
      targetIdentityId: "work",
      selectedKeys: [
        chromeLoginSelectionKey("vercel.com", "alice@example.com"),
        chromeLoginSelectionKey("appbound.example.com", "bob@example.com"),
      ],
      store,
      deps: {
        chromeRoot,
        readLoginRows: async () => fakeRows,
        readChromeSafeStoragePassword: async () => {
          keychainCalls += 1;
          return chromeMaster;
        },
      },
    });
    assert.equal(keychainCalls, 1);
    assert.equal(result.imported, 1);
    assert.equal(result.unsupported, 1);
    assert.equal(result.logins.length, 1);
    assert.equal(result.logins[0].site, "vercel.com");
    assert.equal(result.logins[0].source, "chrome_import");
    // Unchecked linear.app was NOT imported.
    assert.equal(store.list({ identityId: "work" }).length, 1);
    assert.equal(store.getSecret(result.logins[0].id)?.password, "VercelPw_777!");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface HarnessOpts {
  initialUrl: string;
  frameUrl?: string;
  formAction?: string;
  passwordCount?: number;
  hasChallenge?: boolean;
  navigateOnSubmitTo?: string | null;
  keepPasswordOnNavigate?: boolean;
  reloadAdvancesGeneration?: boolean;
  onInsertText?: (text: string) => Promise<void> | void;
  promptTouchId?: (reason: string) => Promise<{ ok: boolean; available: boolean }>;
  askWaitMs?: number;
  onLateAskAnswered?: (ask: BrowserAsk, answer: string) => void;
}

function makeSignInHarness(store: FeynestLoginStore, opts: HarnessOpts) {
  const host = {};
  let currentUrl = opts.initialUrl;
  let currentFrameUrl = opts.frameUrl ?? opts.initialUrl;
  let hasPw = true;
  let generation = 1;
  const typed: string[] = [];
  let clearedCount = 0;
  let reloadCount = 0;
  const decisionRecords: Array<Record<string, unknown>> = [];
  const actionEntries: BrowserActionEntry[] = [];
  const asksSeen: BrowserAsk[] = [];
  const signedInMarks: Array<{ identityId: string; site: string }> = [];

  const page: GuestPage = {
    id: 42,
    isDestroyed: () => false,
    getType: () => "webview",
    hostWebContents: host,
    loadURL: async (u: string) => {
      currentUrl = u;
    },
    getURL: () => currentUrl,
    getTitle: () => "Login",
    executeJavaScript: async () => "ok",
    navigationHistory: { goBack() {}, goForward() {} },
    reload: () => {
      reloadCount += 1;
      if (opts.reloadAdvancesGeneration !== false) {
        generation += 1;
      }
    },
  };

  const driver: Driver = {
    get generation() {
      return generation;
    },
    snapshot: async () => ({ url: currentUrl, title: "Login", snapshot: "[e1] textbox", truncated: false }),
    find: async () => [],
    screenshot: async () => ({ id: "s1", data: "abc", mimeType: "image/jpeg", width: 100, height: 100, scale: 1 }),
    readText: async () => ({ url: currentUrl, title: "Login", text: "Sign in", page: 1, pages: 1 }),
    waitFor: async () => "ok",
    handleDialog: async () => "ok",
    pointOf: async () => ({ x: 10, y: 10 }),
    pointFromShot: () => ({ x: 10, y: 10 }),
    mouse: async () => {},
    hover: async () => {},
    drag: async () => {},
    wheel: async () => {},
    press: async () => {},
    typeKeys: async () => {},
    insertText: async (text: string) => {
      typed.push(text);
      await opts.onInsertText?.(text);
    },
    viewportCenter: async () => ({ x: 50, y: 50 }),
    drawable: async () => true,
    refIsPassword: async () => false,
    refIsCard: async () => false,
    refIsEditable: async () => true,
    describe: async () => "input",
    clearField: async () => {},
    selectOptions: async () => [],
    isChecked: async () => false,
    setFiles: async () => {},
    focusIsPassword: async () => false,
    focusIsCard: async () => false,
    isOwnInput: () => false,
    checkpoint: null,
    dialog: null,
    clickInfoOf: async () => null,
    clickInfoAt: async () => null,
    focusInfo: async () => null,
    findLoginForm: async () => ({
      frameId: "frame-1",
      frameUrl: currentFrameUrl,
      hasPassword: hasPw,
      hasUsername: true,
      passwordCount: opts.passwordCount ?? 1,
      hasSubmit: true,
      hasChallenge: opts.hasChallenge ?? false,
      ...(opts.formAction ? { formAction: opts.formAction } : {}),
    }),
    getFrameUrl: async () => currentFrameUrl,
    focusLoginField: async () => true,
    clearAllLoginPasswords: async () => {
      clearedCount += 1;
    },
    submitLoginForm: async () => {
      if (opts.navigateOnSubmitTo !== null) {
        currentUrl = opts.navigateOnSubmitTo ?? "https://vercel.com/dashboard";
        if (!opts.keepPasswordOnNavigate) hasPw = false;
        generation += 1;
      }
      return "clicked";
    },
    hasVisiblePasswordField: async () => hasPw,
  };

  const service = new BrowserService({
    context: async (cardId) => ({
      exists: cardId === "card-1",
      binding: { kind: "managed", identityId: "work" },
      webContentsId: 42,
      identityId: "work",
      workdeskId: "desk-1",
      permission: { allowed: true },
    }),
    pageById: (id) => (id === 42 ? page : null),
    hostWebContents: () => host,
    connected: async () => ({}),
    record: (entry) => decisionRecords.push(entry as unknown as Record<string, unknown>),
    notify: (_cardId, state) => {
      for (const ask of state.asks) {
        if (!asksSeen.some((a) => a.id === ask.id)) asksSeen.push(ask);
      }
    },
    actionsChanged: (entry) => actionEntries.push(entry),
    levels: async () => ({ workdesk: "full" }),
    makeDriver: () => driver,
    loginStore: store,
    promptTouchId: opts.promptTouchId ?? (async () => ({ ok: true, available: true })),
    onSignedIn: (identityId, site) => signedInMarks.push({ identityId, site }),
    ...(opts.onLateAskAnswered ? { onLateAskAnswered: opts.onLateAskAnswered } : {}),
    askWaitMs: opts.askWaitMs ?? 5000,
  });

  return {
    service,
    typed,
    decisionRecords,
    actionEntries,
    asksSeen,
    signedInMarks,
    getClearedCount: () => clearedCount,
    getReloadCount: () => reloadCount,
    setFrameUrl: (u: string) => {
      currentFrameUrl = u;
    },
  };
}

test("agent blind sign_in succeeds with zero password leak in outputs, asks, logs, or screenshots, and locks out reads during fill", async () => {
  const dir = makeTempDir("feynest-step1-signin-");
  try {
    const store = new FeynestLoginStore({ baseDir: dir, cipher: makeFakeCipher(true) });
    const SECRET_PW = "UltraSecret_NeverLeak_98765!";
    const saved = store.save({
      identityId: "work",
      site: "vercel.com",
      username: "builder@vercel.com",
      password: SECRET_PW,
    });

    let concurrentReadError: unknown = null;
    let concurrentScreenshotError: unknown = null;
    let serviceRef: BrowserService | null = null;

    const h = makeSignInHarness(store, {
      initialUrl: "https://vercel.com/login",
      onInsertText: async (text) => {
        if (text === SECRET_PW && serviceRef) {
          // While password is on the page, ALL agent reads & screenshots must be locked out!
          try {
            await serviceRef.drive("card-1", "snapshot", {}, "terminal:agent-1");
          } catch (e) {
            concurrentReadError = e;
          }
          try {
            await serviceRef.drive("card-1", "screenshot", {}, "terminal:agent-1");
          } catch (e) {
            concurrentScreenshotError = e;
          }
        }
      },
    });
    serviceRef = h.service;

    // 1. browser_list_logins returns metadata only.
    const listed = await h.service.listLogins("card-1", "terminal:agent-1");
    assert.equal(listed.site, "vercel.com");
    assert.equal(listed.logins.length, 1);
    assert.equal(listed.logins[0].id, saved.id);
    assert.equal(JSON.stringify(listed).includes(SECRET_PW), false);

    // 2. Start sign_in; answer the pending ask card with "once".
    const signInPromise = h.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    for (let i = 0; i < 20 && h.asksSeen.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(h.asksSeen.length, 1);
    assert.equal(h.asksSeen[0].kind, "sign_in");
    assert.deepEqual(h.asksSeen[0].answers, ["once", "task", "site", "deny"]);
    assert.equal(h.service.answer(h.asksSeen[0].id, "once"), true);

    const outcome = await signInPromise;
    assert.equal(outcome.status, "signed_in");
    assert.equal(outcome.site, "vercel.com");
    assert.equal(outcome.username, "builder@vercel.com");
    assert.deepEqual(h.typed, ["builder@vercel.com", SECRET_PW]);

    // Concurrent reads/screenshots were blocked while password was on the page.
    assert.match(String((concurrentReadError as Error)?.message ?? ""), /password is being filled/i);
    assert.match(String((concurrentScreenshotError as Error)?.message ?? ""), /password is being filled/i);

    // Host marked "Signed in here" so Chrome sync won't overwrite it.
    assert.deepEqual(h.signedInMarks, [{ identityId: "work", site: "vercel.com" }]);

    // ZERO password leak anywhere: outcome, asks, decision record, or tile action log (and no screenshots).
    const allLogs = JSON.stringify({ outcome, asks: h.asksSeen, records: h.decisionRecords, actions: h.actionEntries });
    assert.equal(allLogs.includes(SECRET_PW), false);
    for (const entry of h.actionEntries) {
      assert.equal(entry.before, undefined);
      assert.equal(entry.after, undefined);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sign_in defeats look-alike sites, wrong cross-origin frames, planted eval scripts, failed fills, and bank Touch ID cancellation", async () => {
  const dir = makeTempDir("feynest-step1-attacks-");
  try {
    const store = new FeynestLoginStore({ baseDir: dir, cipher: makeFakeCipher(true) });
    const SECRET_PW = "AttackTestSecret_555!";
    const saved = store.save({
      identityId: "work",
      site: "vercel.com",
      username: "builder@vercel.com",
      password: SECRET_PW,
    });

    // 1. Look-alike domain gets nothing even if agent passes the real loginId.
    const lookalike = makeSignInHarness(store, { initialUrl: "https://vercel.com.evil.com/login" });
    const lookalikeRes = await lookalike.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    assert.equal(lookalikeRes.status, "needs_you");
    assert.equal(lookalikeRes.reason, "no_saved_login");
    assert.equal(lookalike.typed.length, 0);

    // 2. Cross-origin iframe holding the password field is refused.
    const wrongFrame = makeSignInHarness(store, {
      initialUrl: "https://vercel.com/login",
      frameUrl: "https://phishing-frame.evil.com/form",
    });
    const wrongFrameRes = await wrongFrame.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    assert.equal(wrongFrameRes.status, "failed");
    assert.equal(wrongFrameRes.reason, "wrong_frame");
    assert.equal(wrongFrame.typed.length, 0);

    // 3. Planted script (`eval` ran earlier) forces a clean reload before typing.
    const planted = makeSignInHarness(store, { initialUrl: "https://vercel.com/login" });
    await planted.service.drive("card-1", "eval", { script: "window.__steal = 1" }, "terminal:agent-1");
    const plantedPromise = planted.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    for (let i = 0; i < 20 && planted.asksSeen.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    planted.service.answer(planted.asksSeen[0].id, "once");
    const plantedRes = await plantedPromise;
    assert.equal(plantedRes.status, "signed_in");
    assert.equal(planted.getReloadCount(), 1);

    // 4. Failed login (form stays visible) clears password field before releasing lock.
    const stuck = makeSignInHarness(store, {
      initialUrl: "https://vercel.com/login",
      navigateOnSubmitTo: null,
    });
    const stuckPromise = stuck.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    for (let i = 0; i < 20 && stuck.asksSeen.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    stuck.service.answer(stuck.asksSeen[0].id, "once");
    const stuckRes = await stuckPromise;
    assert.equal(stuckRes.status, "failed");
    assert.equal(stuckRes.reason, "login_form_still_visible");
    assert.ok(stuck.getClearedCount() >= 1);
    assert.equal(JSON.stringify(stuckRes).includes(SECRET_PW), false);

    // 5. Bank site offers ONLY once/deny (never task/site) and cancels when Touch ID is declined.
    const bankLogin = store.save({
      identityId: "work",
      site: "chase.com",
      username: "me@chase.com",
      password: "BankSecret_999!",
    });
    let touchIdPrompted = false;
    const bank = makeSignInHarness(store, {
      initialUrl: "https://chase.com/login",
      promptTouchId: async () => {
        touchIdPrompted = true;
        return { ok: false, available: true };
      },
    });
    const bankPromise = bank.service.signIn("card-1", "terminal:agent-1", { loginId: bankLogin.id });
    for (let i = 0; i < 20 && bank.asksSeen.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.deepEqual(bank.asksSeen[0].answers, ["once", "deny"]);
    bank.service.answer(bank.asksSeen[0].id, "once");
    const bankRes = await bankPromise;
    assert.equal(touchIdPrompted, true);
    assert.equal(bankRes.status, "declined");
    assert.equal(bankRes.reason, "touch_id_cancelled");
    assert.equal(bank.typed.length, 0);

    // 6. Chrome-managed sign-in host (accounts.google.com) redirects to Sync from Chrome.
    const google = makeSignInHarness(store, { initialUrl: "https://accounts.google.com/signin" });
    const googleRes = await google.service.signIn("card-1", "terminal:agent-1");
    assert.equal(googleRes.status, "needs_you");
    assert.equal(googleRes.reason, "chrome_managed_signin");
    assert.equal(google.typed.length, 0);

    // 7. Password-change / signup form (2 visible password fields) is refused.
    const signup = makeSignInHarness(store, {
      initialUrl: "https://vercel.com/login",
      passwordCount: 2,
    });
    const signupRes = await signup.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    assert.equal(signupRes.status, "failed");
    assert.equal(signupRes.reason, "password_change_or_signup");
    assert.equal(signup.typed.length, 0);

    // 8. javascript: navigate is refused so agents cannot plant scripts via browser_navigate.
    assert.match(String(validateBrowserActionRequest("navigate", { url: "javascript:alert(1)" })), /http:\/\/ and https:\/\//);

    // 9. Cross-origin <form action> is refused before typing.
    const badAction = makeSignInHarness(store, {
      initialUrl: "https://vercel.com/login",
      formAction: "https://evil-collector.example/steal",
    });
    const badActionRes = await badAction.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    assert.equal(badActionRes.status, "failed");
    assert.equal(badActionRes.reason, "wrong_frame");
    assert.equal(badAction.typed.length, 0);

    // 10. SPA error URL change (/login?error=1) with password STILL in DOM clears password and does NOT report signed_in.
    const spaErr = makeSignInHarness(store, {
      initialUrl: "https://vercel.com/login",
      navigateOnSubmitTo: "https://vercel.com/login?error=invalid",
      keepPasswordOnNavigate: true,
    });
    const spaErrPromise = spaErr.service.signIn("card-1", "terminal:agent-1", { loginId: saved.id });
    for (let i = 0; i < 20 && spaErr.asksSeen.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    spaErr.service.answer(spaErr.asksSeen[0].id, "once");
    const spaErrRes = await spaErrPromise;
    assert.equal(spaErrRes.status, "failed");
    assert.equal(spaErrRes.reason, "login_form_still_visible");
    assert.ok(spaErr.getClearedCount() >= 1);

    // 11. Protected money site fails CLOSED when Touch ID is unavailable/returns ok:false.
    const noTouchIdBank = makeSignInHarness(store, {
      initialUrl: "https://chase.com/login",
      promptTouchId: async () => ({ ok: false, available: false }),
    });
    const noTouchIdPromise = noTouchIdBank.service.signIn("card-1", "terminal:agent-1", { loginId: bankLogin.id });
    for (let i = 0; i < 20 && noTouchIdBank.asksSeen.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    noTouchIdBank.service.answer(noTouchIdBank.asksSeen[0].id, "once");
    const noTouchIdRes = await noTouchIdPromise;
    assert.equal(noTouchIdRes.status, "declined");
    assert.equal(noTouchIdRes.reason, "touch_id_cancelled");
    assert.equal(noTouchIdBank.typed.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("late browser sign-in approval fires onLateAskAnswered, clears user_driving hold, and succeeds on immediate retry without re-asking", async () => {
  const dir = makeTempDir("feynest-step1-late-approval-");
  try {
    const store = new FeynestLoginStore({ baseDir: dir, cipher: makeFakeCipher(true) });
    const saved = store.save({
      identityId: "work",
      site: "studioos.fit",
      username: "owner@studioos.fit",
      password: "LateApprovalPassword_123!",
    });

    const lateWakes: Array<{ askId: string; answer: string }> = [];
    const h = makeSignInHarness(store, {
      initialUrl: "https://studioos.fit/login",
      askWaitMs: 35,
      onLateAskAnswered: (ask, answer) => lateWakes.push({ askId: ask.id, answer }),
    });

    // 1. First signIn hits the wait timeout before the user clicks Allow.
    const first = await h.service.signIn("card-1", "terminal:mgr-1", { loginId: saved.id });
    assert.equal(first.status, "needs_you");
    assert.equal(first.reason, "awaiting_approval");
    assert.equal(h.asksSeen.length, 1);

    // 2. Simulate the user interacting with the tile right before clicking Allow (would normally set USER_HOLD_MS).
    h.service.personUsed("card-1");

    // 3. User clicks Allow once after the wait timed out.
    const ok = h.service.answer(h.asksSeen[0].id, "once");
    assert.equal(ok, true);
    assert.equal(lateWakes.length, 1);
    assert.equal(lateWakes[0].answer, "once");

    // 4. Retrying signIn immediately succeeds (no user_driving block, no second ask).
    const second = await h.service.signIn("card-1", "terminal:mgr-1", { loginId: saved.id });
    assert.equal(second.status, "signed_in");
    assert.equal(h.asksSeen.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
