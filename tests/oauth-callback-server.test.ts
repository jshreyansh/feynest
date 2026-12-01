import test from "node:test";
import assert from "node:assert/strict";
import { startOAuthCallbackServer } from "../electron/oauth-callback-server.ts";

test("OAuth callback listens and receives a PKCE code without a development global", async () => {
  const server = startOAuthCallbackServer();
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/callback?code=fixture-code`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Processing login/);
    assert.deepEqual(await server.resultPromise, { type: "success", code: "fixture-code" });
  } finally {
    server.shutdown();
  }
});

test("OAuth callback reports a provider rejection without trying to sign in", async () => {
  const server = startOAuthCallbackServer();
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/callback?error=access_denied&error_description=Fixture%20rejection`);
    assert.equal(response.status, 200);
    assert.deepEqual(await server.resultPromise, { type: "error", error: "access_denied", description: "Fixture rejection" });
  } finally {
    server.shutdown();
  }
});
