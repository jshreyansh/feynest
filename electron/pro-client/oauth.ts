/**
 * Signing in with Apple, Google or GitHub in the person's own browser. The
 * provider's answer comes back to a listener on this Mac that only takes the
 * one carrying this sign-in's `state`, and turns into the proof the Feynest
 * cloud checks. Every proof is tied to the cloud's one-time nonce.
 */

import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { AuthProofV1, ProProvider } from "../../shared/pro-account";
import { isRecord, type FetchLike } from "./cloud-api";
import { loopbackRedirect, type ProConfig } from "./config";
import { ProClientError } from "./error";

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const MAX_FORM_BYTES = 64 * 1024;

export interface ProofRequest {
  provider: ProProvider;
  nonce: string;
  config: ProConfig;
  openExternal: (url: string) => Promise<void>;
  fetchImpl: FetchLike;
  signal: AbortSignal;
  timeoutMs?: number;
}

const random = (): string => crypto.randomBytes(32).toString("base64url");
const s256 = (text: string): string => crypto.createHash("sha256").update(text, "ascii").digest("base64url");
const sameText = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** The page the browser tab ends on. System colours only, and nothing from the request is ever shown. */
function page(title: string, line: string, script = "", nonce = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Feynest</title>
<style nonce="${nonce}">body{font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:Canvas;color:CanvasText}main{text-align:center;padding:2rem}h1{font-size:18px;margin:0 0 4px}p{margin:0;opacity:.7}</style></head>
<body><main><h1 id="t">${title}</h1><p id="l">${line}</p></main>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;
}
const DONE = ["Back to Feynest", "Feynest is finishing up. You can close this tab."] as const;
const STOPPED = ["Sign-in stopped", "Nothing changed. You can close this tab and try again in Feynest."] as const;
const NOT_OURS = ["This sign-in isn't open any more", "Start again from Feynest."] as const;
/** Apple's answer can come after the #, which a server never sees: the page posts it back to this listener. */
const FORWARD_FRAGMENT = `(function(){var h=location.hash.slice(1);history.replaceState(null,"",location.pathname);
var show=function(a,b){document.getElementById("t").textContent=a;document.getElementById("l").textContent=b};
if(!h){show(${JSON.stringify(NOT_OURS[0])},${JSON.stringify(NOT_OURS[1])});return}
fetch(location.pathname,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:h}).then(function(r){
if(r.ok)show(${JSON.stringify(DONE[0])},${JSON.stringify(DONE[1])});else show(${JSON.stringify(NOT_OURS[0])},${JSON.stringify(NOT_OURS[1])})})})();`;

interface Listener {
  port: number;
  answer: Promise<URLSearchParams>;
  close: () => void;
}

/** Listens on this Mac only. A request with the wrong `state` is turned away and doesn't end the wait. */
async function listen(o: { port: number; path: string; state: string; signal: AbortSignal; timeoutMs: number }): Promise<Listener> {
  let resolve!: (answer: URLSearchParams) => void;
  let reject!: (error: Error) => void;
  const answer = new Promise<URLSearchParams>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // It may be turned down while the browser is still opening, before anyone waits on it.
  answer.catch(() => {});

  const server = http.createServer((req, res) => {
    const send = (status: number, [title, line]: readonly [string, string], script = "") => {
      const nonce = random();
      res.writeHead(status, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'`,
        connection: "close",
      });
      res.end(page(title, line, script, nonce));
    };
    const take = (params: URLSearchParams) => {
      if (!sameText(params.get("state") ?? "", o.state)) return send(400, NOT_OURS);
      const refused = params.get("error");
      send(200, refused ? STOPPED : DONE);
      if (!refused) resolve(params);
      else if (refused === "access_denied" || refused === "user_cancelled_authorize") reject(new ProClientError("cancelled", "Sign-in was cancelled."));
      else reject(new ProClientError("provider_failed", "The sign-in page reported a problem."));
    };

    const port = (server.address() as AddressInfo | null)?.port;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // A page on another site that points its own name at this Mac sends that name.
    if (req.headers.host !== `127.0.0.1:${port}` || url.pathname !== o.path) return send(404, NOT_OURS);
    if (req.method === "GET") {
      if (url.searchParams.has("state")) return take(url.searchParams);
      return send(200, ["Finishing sign-in", "One moment."], FORWARD_FRAGMENT);
    }
    if (req.method !== "POST") return send(405, NOT_OURS);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_FORM_BYTES) req.destroy();
      else chunks.push(chunk);
    });
    req.on("end", () => take(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
  });

  await new Promise<void>((ready, failed) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      failed(
        error.code === "EADDRINUSE"
          ? new ProClientError("port_in_use", `Port ${o.port} on this Mac is in use, so the sign-in can't come back to Feynest.`)
          : new ProClientError("provider_failed", "Feynest couldn't open its sign-in listener."),
      ),
    );
    server.listen(o.port, "127.0.0.1", ready);
  });

  const onAbort = () => reject(new ProClientError("cancelled", "Sign-in was cancelled."));
  const timer = setTimeout(() => reject(new ProClientError("timed_out", "The sign-in wasn't finished in time.")), o.timeoutMs);
  if (o.signal.aborted) onAbort();
  else o.signal.addEventListener("abort", onAbort, { once: true });
  return {
    port: (server.address() as AddressInfo).port,
    answer,
    close: () => {
      clearTimeout(timer);
      o.signal.removeEventListener("abort", onAbort);
      server.close();
    },
  };
}

function authorizeUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}
function need(params: URLSearchParams, name: string): string {
  const value = params.get(name);
  if (!value) throw new ProClientError("provider_failed", "The sign-in page's answer was incomplete.");
  return value;
}

/** Opens the browser, waits for the person, and returns the proof. Rejects when they cancel or run out of time. */
export async function proveIdentity(request: ProofRequest): Promise<AuthProofV1> {
  const { provider, config, nonce, signal, openExternal } = request;
  const timeoutMs = request.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
  const state = random();
  const notConfigured = () => new ProClientError("not_configured", "This sign-in isn't set up in this version of Feynest.");
  const run = async <T>(where: { port: number; path: string }, open: (port: number) => string, finish: (answer: URLSearchParams, port: number) => T | Promise<T>): Promise<T> => {
    const listener = await listen({ ...where, state, signal, timeoutMs });
    try {
      await openExternal(open(listener.port));
      return await finish(await listener.answer, listener.port);
    } finally {
      listener.close();
    }
  };

  if (provider === "github") {
    const app = config.github;
    const where = app && loopbackRedirect(app.redirectUri);
    if (!app || !where) throw notConfigured();
    // The cloud knows this sign-in is its own because the verifier starts with its nonce.
    const codeVerifier = `${nonce}${random()}`;
    return run(
      where,
      () => authorizeUrl(config.endpoints.githubAuthorize, { client_id: app.clientId, redirect_uri: app.redirectUri, state, code_challenge: s256(codeVerifier), code_challenge_method: "S256" }),
      (answer) => ({ provider, code: need(answer, "code"), codeVerifier, redirectUri: app.redirectUri }),
    );
  }

  if (provider === "google") {
    const app = config.google;
    if (!app) throw notConfigured();
    const codeVerifier = random();
    const redirectUri = (port: number) => `http://127.0.0.1:${port}/callback/google`;
    return run(
      { port: 0, path: "/callback/google" },
      (port) =>
        authorizeUrl(config.endpoints.googleAuthorize, {
          client_id: app.clientId, redirect_uri: redirectUri(port), response_type: "code", scope: "openid", state, nonce, code_challenge: s256(codeVerifier), code_challenge_method: "S256", prompt: "select_account",
        }),
      async (answer, port) => ({ provider, idToken: await googleIdToken(request, { code: need(answer, "code"), codeVerifier, redirectUri: redirectUri(port) }) }),
    );
  }

  const app = config.apple;
  if (!app) throw notConfigured();
  return run(
    { port: app.callbackPort, path: "/callback/apple" },
    // No scope: Feynest needs neither the name nor the email, and Apple then allows a plain redirect.
    () => authorizeUrl(config.endpoints.appleAuthorize, { client_id: app.clientId, redirect_uri: app.redirectUri, response_type: "code id_token", response_mode: "fragment", state, nonce }),
    (answer) => ({ provider: "apple" as const, idToken: need(answer, "id_token"), authorizationCode: need(answer, "code") }),
  );
}

async function googleIdToken(request: ProofRequest, o: { code: string; codeVerifier: string; redirectUri: string }): Promise<string> {
  const app = request.config.google!;
  let reply: unknown;
  try {
    const response = await request.fetchImpl(request.config.endpoints.googleToken, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code", client_id: app.clientId, ...(app.clientSecret ? { client_secret: app.clientSecret } : {}), code: o.code, code_verifier: o.codeVerifier, redirect_uri: o.redirectUri,
      }).toString(),
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
    });
    reply = await response.json();
  } catch {
    if (request.signal.aborted) throw new ProClientError("cancelled", "Sign-in was cancelled.");
    throw new ProClientError("provider_failed", "Google didn't answer.");
  }
  if (!isRecord(reply) || typeof reply.id_token !== "string") throw new ProClientError("provider_failed", "Google didn't confirm the sign-in.");
  return reply.id_token;
}
