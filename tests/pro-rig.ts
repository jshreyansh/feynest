/** The real account service against the fake cloud, with a person who signs in when the browser opens. */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ProState } from "../shared/pro-account";
import { proConfig } from "../electron/pro-client/config";
import { deviceSigner } from "../electron/pro-client/device-signer";
import { ProService, type ProServiceDeps } from "../electron/pro-client/service";
import { newRelayKey, type RelayKeyPair } from "../electron/mobile-bridge/relay-identity";
import { FakeCloud } from "./pro-cloud-fake";

export const APPLE_PAGE = "https://feynest.test/apple";
export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}
export const until = async (what: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`Gave up waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

export class Rig {
  opened: string[] = [];
  states: ProState[] = [];
  returned = 0;
  /** Who signs in on the provider's page. */
  person = "sam";
  /** Takes the place of the person, for sign-ins that go another way. */
  browser: ((url: URL) => Promise<void>) | null = null;
  keychain = true;
  clock = 0;
  pro!: ProService;
  private pages: Promise<unknown>[] = [];
  private constructor(readonly cloud: FakeCloud, readonly dir: string, readonly port: number, readonly key: RelayKeyPair) {}

  static async start(): Promise<Rig> {
    const rig = new Rig(await new FakeCloud().start(), fs.mkdtempSync(path.join(os.tmpdir(), "pro-")), await freePort(), newRelayKey());
    rig.pro = rig.open();
    return rig;
  }
  env(): NodeJS.ProcessEnv {
    return {
      FEYNEST_CLOUD_API_URL: this.cloud.url, FEYNEST_PRO_CALLBACK_PORT: String(this.port), FEYNEST_PRO_GITHUB_CLIENT_ID: "gh", FEYNEST_PRO_GOOGLE_CLIENT_ID: "goog", FEYNEST_PRO_APPLE_CLIENT_ID: "si.feynest.web",
      FEYNEST_PRO_APPLE_REDIRECT_URI: APPLE_PAGE,
    } as NodeJS.ProcessEnv;
  }
  /** Another launch of Feynest on the same Mac. */
  open(over: Partial<ProServiceDeps> = {}): ProService {
    return new ProService({
      dir: this.dir,
      config: proConfig(this.env()),
      secrets: { available: () => this.keychain, encrypt: (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)), decrypt: (data) => Buffer.from([...data].map((b) => b ^ 0x5a)).toString("utf8") },
      signer: () => deviceSigner(this.key),
      deviceName: () => "Studio Mac",
      openExternal: async (raw) => {
        this.opened.push(raw);
        const url = new URL(raw);
        if (["github.com", "accounts.google.com", "appleid.apple.com"].includes(url.hostname)) this.pages.push((this.browser ?? this.signInAs)(url));
      },
      changed: (state) => this.states.push(state),
      returned: () => { this.returned += 1; },
      // Google's token exchange is the one call that isn't to the Feynest cloud.
      fetchImpl: async (url, init) => {
        if (!url.startsWith("https://oauth2.googleapis.com/token")) return fetch(url, init);
        const form = new URLSearchParams(String(init.body));
        const [who, nonce, challenge] = form.get("code")!.split("~");
        const ok = crypto.createHash("sha256").update(form.get("code_verifier")!).digest("base64url") === challenge;
        return Response.json(ok ? { id_token: `${who}~${nonce}` } : { error: "invalid_grant" }, { status: ok ? 200 : 400 });
      },
      now: () => Date.now() + this.clock,
      checkoutPollMs: 10,
      signInTimeoutMs: 5_000,
      ...over,
    });
  }
  signInAs = async (url: URL): Promise<void> => {
    const q = url.searchParams;
    const back = new URL(url.hostname === "appleid.apple.com" ? `http://127.0.0.1:${this.port}/callback/apple` : q.get("redirect_uri")!);
    if (url.hostname === "appleid.apple.com") {
      await fetch(back, { method: "POST", body: new URLSearchParams({ state: q.get("state")!, code: "apple-code", id_token: `${this.person}~${q.get("nonce")}` }) });
      return;
    }
    back.searchParams.set("state", q.get("state")!);
    back.searchParams.set("code", url.hostname === "github.com" ? `${this.person}~${q.get("code_challenge")}` : `${this.person}~${q.get("nonce")}~${q.get("code_challenge")}`);
    await fetch(back);
  };
  async stop(): Promise<void> {
    this.pro.stop();
    await Promise.allSettled(this.pages);
    await this.cloud.stop();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
