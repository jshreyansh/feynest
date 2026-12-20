// End-to-end check of a running relay: a pretend Mac invites a pretend phone,
// they swap a message both ways, the phone's message waits while the Mac is
// away, and a stranger is turned away.
//   node relay/scripts/smoke.mjs https://feynest-relay.<you>.workers.dev
// Needs Node 22+ (built-in WebSocket and WebCrypto).

const base = (process.argv[2] ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const subtle = globalThis.crypto.subtle;
const b64u = (buf) => Buffer.from(buf).toString("base64url");

async function newKey() {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  const id = b64u(await subtle.digest("SHA-256", spki));
  const sign = async (m) => b64u(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(m)));
  return { spki, id, sign };
}

function open(roomId, key, role, extra = {}) {
  const url = `${base.replace(/^http/, "ws")}/v1/rooms/${roomId}/connect`;
  const ws = new WebSocket(url);
  const frames = [];
  const waiters = [];
  ws.addEventListener("message", (e) => {
    const f = JSON.parse(e.data);
    frames.push(f);
    for (const w of [...waiters]) if (w.test(f)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(f); }
  });
  const closed = new Promise((r) => ws.addEventListener("close", (e) => r(e.code)));
  const next = (test, ms = 5000) =>
    new Promise((resolve, reject) => {
      const hit = frames.find(test);
      if (hit) { frames.splice(frames.indexOf(hit), 1); return resolve(hit); }
      const w = { test, resolve };
      waiters.push(w);
      setTimeout(() => reject(new Error(`timed out waiting (${role})`)), ms);
    });
  const ready = new Promise((r) => ws.addEventListener("open", r)).then(async () => {
    const ts = Date.now();
    const sig = await key.sign(["feynest-relay-hello-v1", roomId, role, String(ts)].join("\n"));
    ws.send(JSON.stringify({ t: "hello", v: 1, role, key: b64u(key.spki), ts, sig, ...extra }));
  });
  return { ws, next, closed, ready, send: (f) => ws.send(JSON.stringify(f)) };
}

const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) process.exitCode = 1; };

const health = await fetch(`${base}/v1/health`).then((r) => r.json());
check(health.ok === true, "health");

const macKey = await newKey();
const room = macKey.id;
let mac = open(room, macKey, "mac");
await mac.ready;
check((await mac.next((f) => f.t === "welcome")).role === "mac", "Mac gets in");

const token = b64u(crypto.getRandomValues(new Uint8Array(24)));
mac.send({ t: "invite", tokenHash: b64u(await subtle.digest("SHA-256", new TextEncoder().encode(token))), expiresAt: Date.now() + 120_000 });
await new Promise((r) => setTimeout(r, 300));

const phoneKey = await newKey();
const phone = open(room, phoneKey, "device", { invite: token, name: "Smoke phone", kind: "phone" });
await phone.ready;
check((await phone.next((f) => f.t === "welcome")).id === phoneKey.id, "phone joins with the invite");
check((await mac.next((f) => f.t === "device_added")).device.name === "Smoke phone", "Mac hears about the phone");

phone.send({ t: "send", to: "mac", wire: { hi: "from phone" } });
const atMac = await mac.next((f) => f.t === "recv");
check(atMac.wire.hi === "from phone" && atMac.from === phoneKey.id, "phone → Mac");
mac.send({ t: "send", to: "*", wire: { hi: "from Mac" } });
check((await phone.next((f) => f.t === "recv")).wire.hi === "from Mac", "Mac → phone");

mac.ws.close(1000);
await phone.next((f) => f.t === "presence" && f.online === false);
check(true, "phone sees the Mac go away");
phone.send({ t: "send", to: "mac", wire: { waited: true } });
await new Promise((r) => setTimeout(r, 300));
mac = open(room, macKey, "mac");
await mac.ready;
check((await mac.next((f) => f.t === "recv")).wire.waited === true, "message waited for the Mac");

const stranger = open(room, await newKey(), "device", { invite: token });
await stranger.ready;
check((await stranger.next((f) => f.t === "error")).code === "not_paired", "used invite turns a stranger away");

for (const c of [mac, phone]) c.ws.close(1000);
setTimeout(() => process.exit(), 200);
