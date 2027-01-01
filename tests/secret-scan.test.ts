import test from "node:test";
import assert from "node:assert/strict";
import { hideSecrets, scanSecrets } from "../shared/secret-scan.ts";

// Put together here, so this file holds nothing a scanner would stop.
const KEY = ["sk", "ant", "a1B2c3D4e5F6g7H8i9J0k1L2"].join("-");
const AWS = "AKIA" + "Q3EGBX7Y2MNPLK4T";
const RANDOM = "q8Zt3vKp" + "L0xW7nRb" + "5YcJ2mHd";

test("known shapes are found anywhere, masked, with their line", () => {
  const text = `first\nconst k = "${KEY}"; // mine\nlast`;
  const [hit, ...rest] = scanSecrets("src/a.ts", text);
  assert.equal(rest.length, 0);
  assert.equal(hit.rule, "provider_key");
  assert.equal(hit.line, 2);
  assert.equal(text.slice(hit.start, hit.end), KEY);
  assert.ok(!hit.masked.includes(KEY) && hit.masked.includes("[hidden]"));
  assert.equal(scanSecrets("tests/fixtures/a.ts", `k=${AWS}`).length, 1);
  assert.equal(scanSecrets("package-lock.json", `k=${AWS}`).length, 1);
  assert.equal(scanSecrets("k.pem", ["-----BEGIN RSA", "PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----"].join(" "))[0].rule, "private_key");
  assert.equal(scanSecrets("a.ts", `postgres://me:${RANDOM}@db.host/x`)[0].rule, "connection_string");
  assert.equal(scanSecrets("a.ts", `redis://:${RANDOM}@db.host:6379`)[0]?.rule, "connection_string");
});

test("two on one line are both hidden in each snippet", () => {
  for (const hit of scanSecrets("a.ts", `a="${KEY}" b="${AWS}"`)) assert.ok(!hit.masked.includes(KEY) && !hit.masked.includes(AWS));
});

test("random values count only where they're named as secrets, and not in quiet files", () => {
  assert.equal(scanSecrets("src/a.ts", `const apiSecret = "${RANDOM}"`)[0]?.rule, "assigned_secret");
  assert.equal(scanSecrets("src/a.ts", `const id = "${RANDOM}"`).length, 0);
  for (const file of ["package-lock.json", ".env.example", "tests/a.ts", "a.test.ts"]) assert.equal(scanSecrets(file, `secret=${RANDOM}`).length, 0, file);
  for (const value of ["process.env.API_TOKEN_VALUE", "your-api-key-goes-here1", "0123456789abcdef0123456789abcdef", "xxxxxxxxxxxxxxxxxxxx", "settings.token.value1.name"]) assert.equal(scanSecrets("src/a.ts", `apiToken = "${value}"`).length, 0, value);
});

test("in a real .env what's named like a secret is one, however it looks; an example or a public setting isn't", () => {
  const hex = "9f86d081884c7d659a2feaa0c55ad015" + "a3bf4f1b2b0b822cd15d6c15b0f00a08";
  for (const line of [`DB_PASS=${RANDOM}`, "DB_PASSWORD=hunter2!x", `SESSION_SECRET=${hex}`, `export APP_KEY="two words"`, `# OLD_TOKEN='abcd1234'`, `STRIPE=${RANDOM}`]) {
    for (const file of [".env", "apps/web/.env.production", ".env.local", "prod.env", ".envrc"]) {
      const [hit, ...rest] = scanSecrets(file, `PORT=3000\n${line}\nDEBUG=true`);
      assert.equal(rest.length, 0, `${file} ${line}`);
      assert.equal(hit?.line, 2, `${file} ${line}`);
      assert.ok(hit.masked.includes("[hidden]") && !hit.masked.includes("hunter2"), hit.masked);
    }
    for (const file of [".env.example", ".env.local.example", "example.env", ".env.sample", ".env.template", ".env.dist"]) assert.equal(scanSecrets(file, line).length, 0, `${file} ${line}`);
  }
  for (const line of ["DB_PASSWORD=", "DB_PASSWORD=postgres", "DB_PASSWORD=${OTHER}", "API_KEY=your-key-here", "TOKEN_TTL=360000", "MAX_TOKENS=200000", "AUTH_URL=https://example.org/login", "NEXT_PUBLIC_KEY=abcdef123", "AUTH_PROVIDER=google", "CACHE_KEY_PREFIX=myapp", "TOKENIZER_MODEL=bert-base", "API_KEY_HEADER=X-Api-Key", `STRIPE_PUBLISHABLE_KEY=pk_test_${RANDOM}`, `GOOGLE_CLIENT_ID=${RANDOM}`, "NODE_ENV=production"]) assert.equal(scanSecrets(".env", line).length, 0, line);
  assert.equal(scanSecrets("src/a.ts", "DB_PASSWORD=hunter2!x").length, 0);
  assert.equal(hideSecrets(".env", "A=1\nDB_PASSWORD='hunter2!x'\n"), "A=1\nDB_PASSWORD='[hidden]'\n");
});

test("hiding leaves the rest of the text as it was", () => {
  assert.equal(hideSecrets("a.ts", `x ${KEY} y`), "x [hidden] y");
  assert.equal(hideSecrets("a.ts", "nothing here"), "nothing here");
});
