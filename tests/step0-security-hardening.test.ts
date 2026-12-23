import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import { AgentApiKeyStore, maskAgentApiKey } from "../electron/agent-api-key-store";
import {
  backupUnencryptedCookiesBeforeEncryption,
  COOKIE_BACKUP_DIR_NAME,
  COOKIE_BACKUP_SENTINEL,
} from "../electron/cookie-encryption-backup";
import { BrowserLocalSignInStore, LocalSignInTracker } from "../electron/browser-local-signins";
import { deriveMacChromiumKey } from "../electron/browser-profile-import";
import { syncChromeProfiles } from "../electron/browser-profile-sync";
import { resolveBridgeExecPath } from "../electron/agent-launch";
import { makeBridgeDescriptor } from "../shared/agent-adapters";
import {
  isChromeManagedSignInSite,
  isLoginLikeUrl,
  matchProtectedSite,
  siteKeyForHost,
} from "../shared/browser-local-signins";
import { PAGE_SCRIPT } from "../shared/browser-page-script";
import { managedAdapter, type Driver } from "../electron/browser-service";
import { partitionForBrowserIdentity } from "../shared/browser-profile-import";

const ROOT = path.resolve(import.meta.dirname, "..");

// ── 1. Scoped AgentApiKeyStore replaces broad secure:decrypt IPC ───────────

test("AgentApiKeyStore encrypts on disk (0600), masks hints, and closes one-time migration permanently", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-agent-key-test-"));
  const filePath = path.join(dir, "agent-api-key.enc");
  const fakeCrypto = {
    available: true,
    isAvailable() { return this.available; },
    encrypt: (plaintext: string) => Buffer.from(`enc:${plaintext}`, "utf8"),
    decrypt: (ciphertext: Buffer) => {
      const s = ciphertext.toString("utf8");
      if (!s.startsWith("enc:")) throw new Error("bad ciphertext");
      return s.slice(4);
    },
  };

  try {
    const store = new AgentApiKeyStore({ filePath, crypto: fakeCrypto });
    assert.deepEqual(store.status(), { available: true, hasKey: false, maskedHint: null });
    assert.equal(store.getPlaintextForMain(), null);

    // One-time legacy migration works once on a fresh store.
    const legacyBlob = Buffer.from("enc:sk-legacy-migrated-1234", "utf8").toString("base64");
    const migrated = store.migrateLegacy(legacyBlob);
    assert.equal(migrated.hasKey, true);
    assert.equal(migrated.maskedHint, "sk-l••••1234");
    assert.equal(JSON.stringify(migrated).includes("migrated"), false);
    assert.equal(store.getPlaintextForMain(), "sk-legacy-migrated-1234");

    // File permissions are owner-only and plaintext is absent on disk.
    const stat = fs.statSync(filePath);
    assert.equal(stat.mode & 0o777, 0o600);
    const rawDisk = fs.readFileSync(filePath, "utf8");
    assert.equal(rawDisk.includes("sk-legacy-migrated-1234"), false);

    // Clearing the key keeps the permanent migrated tombstone so a compromised
    // renderer can NEVER clear + re-invoke migrateLegacy as a decrypt oracle.
    store.set("");
    assert.deepEqual(store.status(), { available: true, hasKey: false, maskedHint: null });
    assert.equal(store.getPlaintextForMain(), null);

    const oracleAttempt = Buffer.from("enc:vault-secret-do-not-decrypt", "utf8").toString("base64");
    const afterOracle = store.migrateLegacy(oracleAttempt);
    assert.deepEqual(afterOracle, { available: true, hasKey: false, maskedHint: null });
    assert.equal(store.getPlaintextForMain(), null);

    // Direct set works and masks properly.
    const saved = store.set("sk-ant-api03-super-secret-token-9876");
    assert.equal(saved.hasKey, true);
    assert.equal(saved.maskedHint, "sk-a••••9876");
    assert.equal(store.getPlaintextForMain(), "sk-ant-api03-super-secret-token-9876");

    // Bad base64 ciphertext on a fresh store throws rather than saving raw base64 as a key.
    const freshStore = new AgentApiKeyStore({
      filePath: path.join(dir, "fresh.enc"),
      crypto: fakeCrypto,
    });
    assert.throws(() => freshStore.migrateLegacy("not-valid-ciphertext"), /bad ciphertext/);
    assert.equal(freshStore.status().hasKey, false);

    // Refuses to store plaintext when safeStorage is unavailable.
    fakeCrypto.available = false;
    assert.throws(() => freshStore.set("sk-should-fail"), /safeStorage/i);
    assert.equal(maskAgentApiKey("short"), "••••");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("broad secure:decrypt and secure:encrypt IPC handlers are absent from main and preload", () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, "electron/main.ts"), "utf8");
  const preloadSrc = fs.readFileSync(path.join(ROOT, "electron/preload.ts"), "utf8");
  assert.equal(mainSrc.includes('"secure:decrypt"'), false);
  assert.equal(mainSrc.includes('"secure:encrypt"'), false);
  assert.equal(preloadSrc.includes('"secure:decrypt"'), false);
  assert.equal(preloadSrc.includes('"secure:encrypt"'), false);
});

// ── 2. Payment card fields hidden in snapshots and blocked from agent input ──

function bootPage(html: string) {
  const dom = new JSDOM(html, { url: "https://shop.example.com/checkout", runScripts: "outside-only" });
  const win = dom.window as unknown as Window & { __feynest: any };
  Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 }),
  });
  dom.window.eval(PAGE_SCRIPT);
  return { dom, win, feynest: win.__feynest };
}

test("PAGE_SCRIPT hides payment card fields (autocomplete, underscore/camelCase names, MM/YY, select, and Luhn values) while leaving normal & non-card expiry fields visible", () => {
  const { dom, win, feynest } = bootPage(`<!doctype html><html><body>
    <form id="checkout">
      <label for="email">Email</label>
      <input id="email" type="email" value="alex@example.com" />

      <label for="cc">Card number</label>
      <input id="cc" type="text" autocomplete="cc-number" value="4242 4242 4242 4242" />

      <label for="cc2">Payment Number</label>
      <input id="cc2" type="text" name="payment_card_number" value="5555 5555 5555 4444" />

      <label for="cvc">Billing code</label>
      <input id="cvc" type="text" name="billing_cvv" value="847" />

      <label for="cvc2">Verify</label>
      <input id="cvc2" type="text" id="cardCvc" name="cardCvc" value="321" />

      <label for="exp">Expiry (MM/YY)</label>
      <input id="exp" type="text" placeholder="(MM/YY)" value="09/29" />

      <label for="expm">Exp Month</label>
      <select id="expm" autocomplete="cc-exp-month"><option selected>09</option></select>

      <label for="opaque">Field 1</label>
      <input id="opaque" type="text" value="4111\u00A01111\u00A01111\u00A01111" />

      <label for="note">Postcard message</label>
      <input id="note" type="text" name="postcard_message" value="Wish you were here" />

      <label for="title">Card title</label>
      <input id="title" type="text" name="card_title" value="Sprint planning" />

      <button type="submit">Pay $49</button>
    </form>
    <form id="tokens">
      <label for="tokexp">API token expiry date</label>
      <input id="tokexp" type="text" name="token_expiry_date" value="2027-01-01" />
    </form>
  </body></html>`);

  try {
    const snap = feynest.snapshot();
    const byName = new Map<string, any>(snap.entries.map((e: any) => [e.name, e]));

    // Normal fields and non-payment token expiry remain readable and NOT marked card.
    assert.equal(byName.get("Email").value, "alex@example.com");
    assert.equal(byName.get("Email").states.includes("card"), false);
    assert.equal(byName.get("Postcard message").value, "Wish you were here");
    assert.equal(byName.get("Postcard message").states.includes("card"), false);
    assert.equal(byName.get("Card title").value, "Sprint planning");
    assert.equal(byName.get("Card title").states.includes("card"), false);
    assert.equal(byName.get("API token expiry date").value, "2027-01-01");
    assert.equal(byName.get("API token expiry date").states.includes("card"), false);

    // Card number, underscore/camelCase CVV/CVC, expiry, and cc-exp-month select are masked.
    for (const label of ["Card number", "Payment Number", "Billing code", "Verify", "Expiry (MM/YY)", "Exp Month"]) {
      const entry = byName.get(label);
      assert.ok(entry, `missing entry for ${label}`);
      assert.equal(entry.value, "(hidden)", `${label} leaked value: ${entry.value}`);
      assert.ok(entry.states.includes("card"), `${label} missing card state`);
      assert.equal(feynest.isCard(entry.ref), true, `${label} should report isCard=true`);
    }

    // Even an unlabelled field holding a NBSP-separated Luhn card number never leaks.
    const opaque = byName.get("Field 1");
    assert.equal(opaque.value, "(hidden)");

    // No raw card digits or CVV appear anywhere in snapshot or clickInfo preview.
    const payBtn = byName.get("Pay $49");
    const click = feynest.clickInfo(payBtn.ref);
    const serialized = JSON.stringify({ snap, click });
    for (const secret of ["4242", "5555", "4111", "847", "321", "09/29"]) {
      assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
    }

    (win.document.getElementById("cc") as HTMLInputElement).focus();
    Object.defineProperty(win.document, "hasFocus", { configurable: true, value: () => true });
    assert.equal(feynest.focusedIsCard(), true);
  } finally {
    dom.window.close();
  }
});

test("managed browser service refuses fill, type, paste, typing keys, and copy/cut/delete chords into payment card fields", async () => {
  const inputs: string[] = [];
  const baseDriver = (over: Partial<Driver> = {}): Driver => ({
    checkpoint: null,
    isOwnInput: () => false,
    focusIsPassword: async () => false,
    focusIsCard: async () => false,
    dialog: null,
    snapshot: async () => ({ url: "https://shop.example.com/", title: "Shop", text: "", lines: [], truncated: false }),
    find: async () => [],
    screenshot: async () => ({ id: "s1", data: "", mimeType: "image/jpeg", width: 10, height: 10, scale: 1 }),
    readText: async () => ({ url: "https://shop.example.com/", title: "Shop", text: "", page: 1, pages: 1 }),
    waitFor: async () => "ok",
    handleDialog: async () => "ok",
    pointOf: async () => ({ x: 10, y: 20 }),
    pointFromShot: async (_id, x, y) => ({ x, y }),
    mouse: async () => { inputs.push("mouse"); },
    hover: async () => {},
    drag: async () => {},
    wheel: async () => {},
    press: async (k) => { inputs.push(`press:${k}`); },
    typeKeys: async (t) => { inputs.push(`type:${t}`); },
    insertText: async (t) => { inputs.push(`insert:${t}`); },
    viewportCenter: async () => ({ x: 0, y: 0 }),
    drawable: async () => true,
    refIsPassword: async () => false,
    refIsCard: async () => false,
    refIsEditable: async () => true,
    describe: async (r) => r,
    clearField: async () => {},
    selectOptions: async () => [],
    isChecked: async () => false,
    setFiles: async () => {},
    clickInfoOf: async () => null,
    clickInfoAt: async () => null,
    focusInfo: async () => null,
    ...over,
  });

  const adapter = managedAdapter({
    clipboardFor: () => () => {},
    fileAllowed: () => true,
  });
  const fakePage = {
    isDestroyed: () => false,
    getType: () => "webview",
    hostWebContents: {},
    loadURL: async () => {},
    getURL: () => "https://shop.example.com/",
    getTitle: () => "Shop",
    executeJavaScript: async () => null,
    navigationHistory: { goBack() {}, goForward() {} },
    reload() {},
  };
  const binding = {
    nodeId: "c1",
    backend: "managed" as const,
    url: "https://shop.example.com/",
    title: "Shop",
  };

  // Ref is a card field -> fill, type, paste refused before touching the page.
  const cardRefDriver = baseDriver({ refIsCard: async () => true });
  for (const step of [
    { do: "fill", ref: "e2", text: "4242" },
    { do: "type", ref: "e2", text: "4242" },
    { do: "paste", ref: "e2", text: "4242" },
  ]) {
    const res = (await adapter.execute(
      { binding, page: fakePage, driver: () => cardRefDriver },
      { action: "act", params: { steps: [step] } },
    )) as { ok: boolean; steps: Array<{ error?: string }> };
    assert.equal(res.ok, false, `expected ${step.do} to fail on card ref`);
    assert.match(res.steps[0]?.error ?? "", /payment card field/i);
  }

  // Focused element is a card field -> typing, copy/cut/select-all, and Backspace/Delete refused.
  const focusedCardDriver = baseDriver({ focusIsCard: async () => true });
  for (const step of [
    { do: "type", text: "4242" },
    { do: "press", keys: ["4"] },
    { do: "press", keys: ["Meta+a"] },
    { do: "press", keys: ["Meta+c"] },
    { do: "press", keys: ["Meta+x"] },
    { do: "press", keys: ["Backspace"] },
    { do: "press", keys: ["Delete"] },
  ]) {
    const res = (await adapter.execute(
      { binding, page: fakePage, driver: () => focusedCardDriver },
      { action: "act", params: { steps: [step] } },
    )) as { ok: boolean; steps: Array<{ error?: string }> };
    assert.equal(res.ok, false, `expected ${JSON.stringify(step)} to fail on focused card`);
    assert.match(res.steps[0]?.error ?? "", /payment card field/i);
  }

  assert.deepEqual(inputs, [], "no mouse or keyboard input should have reached the card field");
});

// ── 3. Local Feynest sign-ins stay protected from Chrome sync overwrites ───

const SYNC_PASSWORD = "synthetic-sync-password";

function encryptV10Cookie(host: string, value: string): string {
  const cipher = createCipheriv("aes-128-cbc", deriveMacChromiumKey(SYNC_PASSWORD), Buffer.alloc(16, 0x20));
  const plaintext = Buffer.concat([createHash("sha256").update(host).digest(), Buffer.from(value)]);
  return Buffer.concat([Buffer.from("v10"), cipher.update(plaintext), cipher.final()]).toString("hex");
}

function makeChromeFixture(rows: Array<[string, string, string]>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-local-signin-sync-"));
  fs.writeFileSync(path.join(root, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Default" } } } }));
  fs.mkdirSync(path.join(root, "Default"), { recursive: true });
  fs.writeFileSync(path.join(root, "Default", "Preferences"), "{}");
  const inserts = rows.map(
    ([host, name, val]) =>
      `INSERT INTO cookies(host_key, name, path, value, encrypted_value, expires_utc, is_secure, is_httponly, samesite) VALUES('${host}', '${name}', '/', '', X'${encryptV10Cookie(host, val)}', 0, 1, 1, -1);`,
  );
  execFileSync("/usr/bin/sqlite3", [path.join(root, "Default", "Cookies"), [
    "PRAGMA journal_mode=DELETE;",
    "CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);",
    "INSERT INTO meta(key, value) VALUES('version', '24');",
    "CREATE TABLE cookies(host_key TEXT, name TEXT, path TEXT, value TEXT, encrypted_value BLOB, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);",
    ...inserts,
  ].join("\n")]);
  return root;
}

test("Electron 41 cookie causes (inserted / expired-overwrite), post-sync quiet window, and Chrome sync protection work end to end", async () => {
  assert.equal(siteKeyForHost(".app.vercel.com"), "vercel.com");
  assert.equal(siteKeyForHost(".news.bbc.co.uk"), "bbc.co.uk");
  assert.equal(siteKeyForHost("localhost:3000"), "localhost");
  assert.equal(isChromeManagedSignInSite("google.com"), true);
  assert.equal(isChromeManagedSignInSite("office.com"), true);
  assert.equal(isChromeManagedSignInSite("vercel.com"), false);
  assert.equal(isLoginLikeUrl("https://github.com/login"), true);
  assert.equal(isLoginLikeUrl("https://github.com/jshreyansh/feynest"), false);
  assert.equal(matchProtectedSite(".api.vercel.com", new Set(["vercel.com"])), "vercel.com");

  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-local-signins-store-"));
  const chromeRoot = makeChromeFixture([
    [".google.com", "SID", "chrome-google-sid"],
    [".vercel.com", "authorization", "stale-chrome-vercel"],
    ["app.vercel.com", "session_token", "stale-chrome-vercel-sub"],
    [".github.com", "user_session", "chrome-github"],
  ]);

  try {
    const store = new BrowserLocalSignInStore(path.join(storeDir, "local-signins.json"));
    const tracker = new LocalSignInTracker(store);
    const id = "identity-work";

    // Normal browsing outside login window does NOT mark a site.
    assert.equal(
      tracker.handleCookieChange(id, { domain: ".github.com", name: "user_session", httpOnly: true }, "inserted", false, { now: 1000 }),
      null,
    );
    assert.equal(store.has(id, "github.com"), false);

    // Non-login bot/CSRF cookie on a login page does NOT falsely mark the site.
    tracker.noteNavigation(id, "https://vercel.com/login", 2000);
    assert.equal(
      tracker.handleCookieChange(id, { domain: ".vercel.com", name: "__cf_bm", httpOnly: true, session: false }, "inserted", false, { now: 2500 }),
      null,
    );
    assert.equal(store.has(id, "vercel.com"), false);

    // Electron 41 "inserted" login cookie after visiting /login marks vercel.com.
    assert.equal(
      tracker.handleCookieChange(id, { domain: ".vercel.com", name: "authorization", httpOnly: true }, "inserted", false, { now: 3000 }),
      "marked",
    );
    assert.equal(store.has(id, "vercel.com"), true);

    // Google/Microsoft are never auto-marked (stay on Chrome sync).
    tracker.noteNavigation(id, "https://accounts.google.com/signin", 4000);
    assert.equal(
      tracker.handleCookieChange(id, { domain: ".google.com", name: "SID", httpOnly: true }, "inserted", false, { now: 4500 }),
      null,
    );
    assert.equal(store.has(id, "google.com"), false);

    // Cookies delivered asynchronously right after endSync() stay suppressed during post-sync quiet window.
    tracker.beginSync(id);
    tracker.noteNavigation(id, "https://github.com/login", 5000);
    tracker.endSync(id, 5050);
    assert.equal(
      tracker.handleCookieChange(id, { domain: ".github.com", name: "user_session", httpOnly: true }, "inserted", false, { now: 5500 }),
      null,
    );
    assert.equal(store.has(id, "github.com"), false);

    // Sync from Chrome updates Google and GitHub, but leaves Vercel untouched.
    const written: Array<{ url: string; name: string; value: string }> = [];
    const removed: Array<{ url: string; name: string }> = [];
    const { results } = await syncChromeProfiles(
      [{ identityId: id, sourceProfileId: "Default" }],
      {
        chromeRoot,
        isChromeRunning: async () => false,
        readChromeSafeStoragePassword: async () => SYNC_PASSWORD,
        getProtectedSites: (identityId) => store.protectedSitesFor(identityId),
        fromPartition: (partitionName) => {
          assert.equal(partitionName, partitionForBrowserIdentity(id));
          return {
            cookies: {
              set: async (c: any) => { written.push({ url: c.url, name: c.name, value: c.value }); },
              remove: async (url: string, name: string) => { removed.push({ url, name }); },
            },
            flushStorageData: async () => {},
          };
        },
      },
    );

    assert.equal(results[0]!.status, "synced");
    if (results[0]!.status === "synced") {
      assert.deepEqual(results[0]!.protectedSites, ["vercel.com"]);
      assert.equal(results[0]!.cookies, 2);
    }
    assert.deepEqual(written.map((c) => c.name).sort(), ["SID", "user_session"]);
    assert.equal(removed.some((c) => c.url.includes("vercel.com")), false);

    // Web sign-out (`Set-Cookie: authorization=; Max-Age=0` -> "expired-overwrite") clears the marker.
    assert.equal(
      tracker.handleCookieChange(id, { domain: ".vercel.com", name: "authorization" }, "expired-overwrite", true, {
        now: 9000,
        remainingLoginCookiesForSite: 0,
      }),
      "cleared",
    );
    assert.equal(store.has(id, "vercel.com"), false);

    // Persisted store reloads cleanly from disk.
    store.mark(id, "linear.app", "saved_login", 10_000);
    const reloaded = new BrowserLocalSignInStore(path.join(storeDir, "local-signins.json"));
    assert.equal(reloaded.has(id, "linear.app"), true);
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
    fs.rmSync(chromeRoot, { recursive: true, force: true });
  }
});

// ── 4. Pre-encryption cookie backup (with expiry cleanup) + fuses/entitlements ─

test("backupUnencryptedCookiesBeforeEncryption creates owner-only backups and purges them after retention window", () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-cookie-backup-"));
  try {
    const partA = path.join(userData, "Partitions", "browser-identity-a");
    fs.mkdirSync(path.join(partA, "Network"), { recursive: true });
    fs.writeFileSync(path.join(partA, "Network", "Cookies"), "sqlite-bytes-a");
    fs.writeFileSync(path.join(partA, "Network", "Cookies-wal"), "wal-bytes-a");

    const partB = path.join(userData, "Partitions", "browser-identity-b");
    fs.mkdirSync(partB, { recursive: true });
    fs.writeFileSync(path.join(partB, "Cookies"), "sqlite-bytes-b");

    const first = backupUnencryptedCookiesBeforeEncryption(userData, 1000, 5000);
    assert.equal(first.alreadyDone, false);
    assert.equal(first.backedUp.length, 2);
    assert.equal(first.cleanedExpired, false);
    assert.equal(fs.statSync(path.join(partA, COOKIE_BACKUP_DIR_NAME)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(partA, COOKIE_BACKUP_DIR_NAME, "Network-Cookies")).mode & 0o777, 0o600);
    assert.ok(fs.existsSync(path.join(userData, COOKIE_BACKUP_SENTINEL)));

    // Within retention window: no-op and backup stays intact.
    const during = backupUnencryptedCookiesBeforeEncryption(userData, 3000, 5000);
    assert.equal(during.alreadyDone, true);
    assert.equal(during.cleanedExpired, false);
    assert.ok(fs.existsSync(path.join(partA, COOKIE_BACKUP_DIR_NAME, "Network-Cookies")));

    // Past retention window: plaintext backup directories are automatically purged.
    const expired = backupUnencryptedCookiesBeforeEncryption(userData, 7000, 5000);
    assert.equal(expired.alreadyDone, true);
    assert.equal(expired.cleanedExpired, true);
    assert.equal(fs.existsSync(path.join(partA, COOKIE_BACKUP_DIR_NAME)), false);
    assert.equal(fs.existsSync(path.join(partB, COOKIE_BACKUP_DIR_NAME)), false);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test("bridge descriptor omits ELECTRON_RUN_AS_NODE for native connector and resolves system node for packaged fallback", () => {
  const nativeBridge = makeBridgeDescriptor({
    execPath: "/Applications/Feynest.app/Contents/MacOS/Feynest",
    serverPath: "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
    connectorPath: "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-mcp",
    terminalId: "term-1",
    portFile: "/tmp/port",
  });
  assert.equal(nativeBridge.command, "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-mcp");
  assert.deepEqual(nativeBridge.args, []);
  assert.equal("ELECTRON_RUN_AS_NODE" in nativeBridge.env, false);

  const fallback = resolveBridgeExecPath(
    "/Applications/Feynest.app/Contents/MacOS/Feynest",
    { PATH: "/custom/bin" },
    (file) => file === "/custom/bin/node",
  );
  assert.equal(fallback, "/custom/bin/node");

  const nodeBridge = makeBridgeDescriptor({
    execPath: "/custom/bin/node",
    serverPath: "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
    connectorPath: null,
    terminalId: "term-1",
    portFile: "/tmp/port",
  });
  assert.equal("ELECTRON_RUN_AS_NODE" in nodeBridge.env, false);
});

test("electron-builder.yml enables hardened Electron fuses and mac entitlements drop DYLD & library-validation holes", () => {
  const builderYml = fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8");
  assert.match(builderYml, /electronFuses:/);
  assert.match(builderYml, /runAsNode:\s*false/);
  assert.match(builderYml, /enableCookieEncryption:\s*true/);
  assert.match(builderYml, /enableNodeOptionsEnvironmentVariable:\s*false/);
  assert.match(builderYml, /enableNodeCliInspectArguments:\s*false/);

  const entitlements = fs.readFileSync(path.join(ROOT, "build/entitlements.mac.plist"), "utf8");
  assert.equal(entitlements.includes("com.apple.security.cs.allow-dyld-environment-variables"), false);
  assert.equal(entitlements.includes("com.apple.security.cs.disable-library-validation"), false);
});
