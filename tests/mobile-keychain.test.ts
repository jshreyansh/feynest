import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DeviceStore, type MobileState } from "../electron/mobile-bridge/device-store.ts";
import { newMacKeyPair } from "../electron/mobile-bridge/device-crypto.ts";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity.ts";
import { filePersistence, MobileService, type SecretBox } from "../electron/mobile-bridge/service.ts";

const fresh = (): MobileState => ({ macId: "original-mac", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] });
function fixture(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-keychain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let available = true;
  let failAt = 0;
  let decrypts = 0;
  const secrets: SecretBox = {
    available: () => available,
    encrypt: text => Buffer.from(`sealed:${text}`),
    decrypt: data => {
      if (failAt && ++decrypts >= failAt) throw new Error("Keychain locked or ciphertext corrupt");
      assert.ok(data.toString().startsWith("sealed:"));
      return data.toString().slice(7);
    },
  };
  const persistence = filePersistence(dir, secrets);
  const store = new DeviceStore(persistence, fresh);
  store.add({ deviceId: "phone", name: "My phone", agreeKey: "phone-key", faceIdKey: "face-key", pairedAt: "2026-12-28" });
  persistence.setEnabled(true);
  persistence.setCustomMacName("My Mac");
  const file = path.join(dir, "mobile.json");
  const before = fs.readFileSync(file, "utf8");
  return { dir, file, before, store, secrets, lock: () => { available = false; }, unlock: () => { available = true; failAt = 0; }, fail: (at: number) => { decrypts = 0; failAt = at; } };
}

function service(dir: string, secrets: SecretBox | null) {
  return new MobileService({
    dir, secrets, relay: () => null, managers: async () => [], changed: () => {},
    chat: {
      running: () => false, busy: () => false, transcript: () => null, send: () => false,
      interrupt: () => {}, answer: () => ({ ok: false, reason: "gone" }),
      answerQuestion: () => ({ ok: false, reason: "gone" }), openAsks: () => [], lastReply: () => null,
    },
  });
}

test("only ENOENT creates and persists a fresh identity", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-missing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const persistence = filePersistence(dir, null);
  assert.equal(persistence.load(), null);
  let calls = 0;
  const store = new DeviceStore(persistence, () => { calls++; return fresh(); });
  assert.equal(calls, 1);
  assert.equal(store.loadError, null);
  assert.equal(store.macId, "original-mac");
  const again = new DeviceStore(filePersistence(dir, null), () => assert.fail("must not replace identity"));
  assert.equal(again.macId, store.macId);
  assert.deepEqual(again.relayKey, store.relayKey);
});

for (const mode of ["unavailable", "missing SecretBox", "mac decrypt", "relay decrypt"] as const) {
  test(`${mode}: preserves every byte, blocks writes/pairing, retries original identity`, async t => {
    const f = fixture(t);
    if (mode === "unavailable") f.lock();
    if (mode === "mac decrypt") f.fail(1);
    if (mode === "relay decrypt") f.fail(2);
    const secrets = mode === "missing SecretBox" ? null : f.secrets;
    const persistence = filePersistence(f.dir, secrets);
    let freshCalls = 0;
    const store = new DeviceStore(persistence, () => { freshCalls++; return fresh(); });
    assert.match(store.loadError!.message, /Keychain/);
    assert.equal(freshCalls, 0);
    assert.throws(() => store.macId, /Keychain/);
    assert.throws(() => persistence.save(fresh()), /locked|unreadable/);
    assert.throws(() => persistence.setEnabled(false), /locked|unreadable/);
    assert.throws(() => persistence.setCustomMacName("Replacement"), /locked|unreadable/);
    assert.equal(fs.readFileSync(f.file, "utf8"), f.before);
    // Keep decryption failing for the separate service instance too.
    if (mode === "mac decrypt") f.fail(1);
    if (mode === "relay decrypt") f.fail(2);
    const svc = service(f.dir, secrets);
    assert.equal(svc.status().relay, "error");
    assert.match(svc.status().error!, /Unlock.*Keychain/);
    assert.equal(svc.startPairing().pairing, null);
    await svc.resume();
    assert.equal((await svc.setEnabled(true)).relay, "error");
    assert.equal(fs.readFileSync(f.file, "utf8"), f.before);
    f.unlock();
    if (mode !== "missing SecretBox") {
      assert.equal(store.retryLoad(), true);
      assert.equal(store.loadError, null);
      assert.equal(store.macId, f.store.macId);
      assert.deepEqual(store.macKey, f.store.macKey);
      assert.deepEqual(store.relayKey, f.store.relayKey);
      assert.deepEqual(store.list(), f.store.list());
      await svc.setEnabled(true);
      assert.equal(svc.status().error, undefined);
      assert.equal(svc.macId, f.store.macId);
      assert.equal(svc.roomId, f.store.roomId);
      assert.equal(svc.status().devices.length, 1);
      await svc.shutdown();
    }
    assert.equal(freshCalls, 0);
    assert.equal(fs.readFileSync(f.file, "utf8"), f.before);
  });
}

for (const contents of ["{broken", "null", "{}", "[]", '{"macId":"saved","macKey":"bad","macKeySealed":false,"devices":[]}']) {
  test(`corrupt settings ${contents}: never treated as a missing file`, t => {
    const f = fixture(t);
    fs.writeFileSync(f.file, contents);
    const persistence = filePersistence(f.dir, f.secrets);
    assert.throws(() => persistence.load(), /Cannot read/);
    const store = new DeviceStore(persistence, () => assert.fail("must not reset"));
    assert.ok(store.loadError);
    assert.equal(store.retryLoad(), false);
    assert.throws(() => persistence.save(fresh()), /locked|unreadable/);
    assert.equal(fs.readFileSync(f.file, "utf8"), contents);
    fs.writeFileSync(f.file, f.before);
    assert.equal(store.retryLoad(), true);
    assert.deepEqual(store.relayKey, f.store.relayKey);
  });
}

test("existing unreadable path (EISDIR) blocks initialization and writes", t => {
  const f = fixture(t);
  fs.unlinkSync(f.file);
  fs.mkdirSync(f.file);
  const persistence = filePersistence(f.dir, f.secrets);
  assert.throws(() => persistence.load(), /Cannot read/);
  const store = new DeviceStore(persistence, () => assert.fail("must not reset"));
  assert.ok(store.loadError);
  assert.throws(() => persistence.save(fresh()), /locked|unreadable/);
  assert.equal(fs.statSync(f.file).isDirectory(), true);
});

test("Keychain locks after load: saves never downgrade sealed keys to plaintext", t => {
  const f = fixture(t);
  const persistence = filePersistence(f.dir, f.secrets);
  const state = persistence.load()!;
  f.lock();
  assert.throws(() => persistence.save(state), /Keychain/);
  assert.equal(fs.readFileSync(f.file, "utf8"), f.before);
  f.unlock();
  persistence.save(state);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, "utf8")), JSON.parse(f.before));
});

test("a corrupt decrypted key fails closed even when decrypt does not throw", t => {
  const f = fixture(t);
  const secrets = { ...f.secrets, decrypt: () => '{"privateKey":"","publicKey":""}' };
  const store = new DeviceStore(filePersistence(f.dir, secrets), () => assert.fail("must not reset"));
  assert.match(store.loadError!.message, /Keychain/);
  assert.equal(fs.readFileSync(f.file, "utf8"), f.before);
});

test("legacy file without relay key migrates only after Keychain unlock", t => {
  const f = fixture(t);
  const legacy = JSON.parse(f.before);
  delete legacy.relayKey;
  const before = JSON.stringify(legacy);
  fs.writeFileSync(f.file, before);
  f.lock();
  const store = new DeviceStore(filePersistence(f.dir, f.secrets), () => assert.fail("must not reset"));
  assert.ok(store.loadError);
  assert.equal(fs.readFileSync(f.file, "utf8"), before);
  f.unlock();
  assert.equal(store.retryLoad(), true);
  assert.equal(store.macId, f.store.macId);
  assert.deepEqual(store.macKey, f.store.macKey);
  assert.deepEqual(store.list(), f.store.list());
  assert.ok(store.relayKey.privateKey);
  assert.equal(JSON.parse(fs.readFileSync(f.file, "utf8")).macKeySealed, true);
});

test("Keychain availability probe throwing preserves existing credentials", t => {
  const f = fixture(t);
  const secrets = { ...f.secrets, available: () => { throw new Error("Keychain service unavailable"); } };
  const store = new DeviceStore(filePersistence(f.dir, secrets), () => assert.fail("must not reset"));
  assert.match(store.loadError!.message, /Keychain/);
  assert.equal(fs.readFileSync(f.file, "utf8"), f.before);
});

test("encryption failure during a migration preserves the original file and can be retried", t => {
  const f = fixture(t);
  const legacy = JSON.parse(f.before);
  delete legacy.devices[0].grants;
  const before = JSON.stringify(legacy);
  fs.writeFileSync(f.file, before);
  let locked = true;
  const secrets = { ...f.secrets, encrypt: (text: string) => {
    if (locked) throw new Error("Keychain locked during encrypt");
    return f.secrets.encrypt(text);
  } };
  const store = new DeviceStore(filePersistence(f.dir, secrets), () => assert.fail("must not reset"));
  assert.match(store.loadError!.message, /Keychain/);
  assert.equal(fs.readFileSync(f.file, "utf8"), before);
  locked = false;
  assert.equal(store.retryLoad(), true);
  assert.equal(store.macId, f.store.macId);
  assert.deepEqual(store.macKey, f.store.macKey);
  assert.deepEqual(store.relayKey, f.store.relayKey);
  assert.deepEqual(store.list(), f.store.list());
});
