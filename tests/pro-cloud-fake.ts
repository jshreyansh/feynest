/**
 * A Feynest cloud on this Mac for the account tests: real HTTP, the real
 * envelope, strict request bodies and real P-256 checks, as in
 * feynest-cloud/apps/api. Tests set `summary`, `grants` and `history`.
 */
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { AccountDeviceV1, AuthIdentityV1, BillingGrantV1, BillingHistoryItemV1, BillingSummaryV1, CloudErrorCodeV1, ProProvider } from "../shared/pro-account";

export const DAY = 86_400_000;
const STATUS: Record<CloudErrorCodeV1, number> = {
  unsupported_version: 400, unsupported_operation: 400, unauthenticated: 401, forbidden: 403, stale_epoch: 409, intent_expired: 410, conflict: 409, quota_exceeded: 429, provider_reauth: 401, retryable: 503,
};
class Refusal extends Error {
  constructor(readonly code: CloudErrorCodeV1, message: string, readonly status = STATUS[code]) { super(message); }
}
type Body = Record<string, any>;
interface Session { token: string; sessionId: string; accountId: string; deviceId: string; freshAt: number }
interface Account { id: string; identities: AuthIdentityV1[]; devices: AccountDeviceV1[] }

export function summaryOf(over: Partial<BillingSummaryV1> = {}): BillingSummaryV1 {
  return {
    accountId: "acct_1", asOf: Date.now(), status: "free", store: null, productId: null, willRenew: false, renewsAt: null, accessUntil: null, graceEndsAt: null, cancelledAt: null, exportUntil: null, banner: null,
    usage: { voice: { periodId: null, usedMs: 0, reservedMs: 0, limitMs: 0, remainingMs: 0, resetsAt: null }, artifacts: { usedBytes: 0, limitBytes: 0, count: 0, offloadedCount: 0, offloadedBytes: 0 } },
    ...over,
  };
}
export const proUsage = (usedMs = 0): BillingSummaryV1["usage"] => ({
  voice: { periodId: "p", usedMs, reservedMs: 0, limitMs: 3_600_000, remainingMs: 3_600_000 - usedMs, resetsAt: Date.now() + 20 * DAY },
  artifacts: { usedBytes: 1_500_000_000, limitBytes: 10_000_000_000, count: 3, offloadedCount: 0, offloadedBytes: 0 },
});
export const activeSummary = (over: Partial<BillingSummaryV1> = {}) =>
  summaryOf({ status: "active", store: "paddle", productId: "pro", willRenew: true, renewsAt: Date.now() + 20 * DAY, accessUntil: Date.now() + 20 * DAY, usage: proUsage(12 * 60_000), ...over });
export const grantOf = (over: Partial<BillingGrantV1> = {}): BillingGrantV1 => ({
  grantId: "g1", source: "paddle", sourceCustomerRef: "c", sourceSubscriptionRef: "s", productId: "pro", entitlement: "pro", environment: "production", status: "active",
  currentPeriod: { startsAt: Date.now() - DAY, endsAt: Date.now() + 29 * DAY }, accessUntil: Date.now() + 29 * DAY, willRenew: true, cancelledAt: null, sourceUpdatedAt: Date.now(), ...over,
});

export class FakeCloud {
  url = "";
  requests: { method: string; path: string; body: Body | null; auth: string | null; requestId: string | null }[] = [];
  accounts = new Map<string, Account>();
  sessions: Session[] = [];
  challenges = new Map<string, { provider: string; purpose: string; nonce: string; deviceId: string }>();
  summary = summaryOf();
  grants: BillingGrantV1[] = [];
  history: BillingHistoryItemV1[] = [];
  onlyInCloud = 0;
  appStore = false;
  checkout: { id: string } | null = null;
  deletion: { state: "deleting" | "deleted"; completedAt: number | null } = { state: "deleting", completedAt: null };
  /** Answers a route some other way, once. */
  next = new Map<string, (res: http.ServerResponse) => void>();
  private server = http.createServer((req, res) => void this.answer(req, res));

  async start(): Promise<this> {
    await new Promise<void>((ready) => this.server.listen(0, "127.0.0.1", ready));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((done) => this.server.close(() => done()));
  }
  sent = (path: string) => this.requests.filter((r) => r.path === path);
  addDevice(name: string, enrollment: AccountDeviceV1["enrollment"] = "untrusted", kind: AccountDeviceV1["kind"] = "phone"): string {
    const deviceId = crypto.randomBytes(32).toString("base64url");
    [...this.accounts.values()][0].devices.push({ deviceId, deviceGrantId: `dg_${name}`, publicKey: "k", name, kind, enrollment, addedAt: 1, lastSeenAt: Date.now() - DAY, current: false });
    return deviceId;
  }
  unfresh(): void {
    for (const s of this.sessions) s.freshAt = 0;
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url!, this.url);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? (JSON.parse(raw) as Body) : null;
    const requestId = (req.headers["x-request-id"] as string | undefined) ?? null;
    this.requests.push({ method: req.method!, path: url.pathname, body, auth: req.headers.authorization ?? null, requestId });
    const special = this.next.get(url.pathname);
    if (special) {
      this.next.delete(url.pathname);
      return special(res);
    }
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ schema: "feynest/cloud/v1", requestId, ...(value as object) }));
    };
    try {
      const [status, reply] = this.route(req.method!, url, body, req.headers.authorization?.replace(/^Bearer /, ""));
      send(status, { ok: true, body: reply });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      send(error.status, { ok: false, error: { code: error.code, message: error.message } });
    }
  }

  private route(method: string, url: URL, body: Body | null, token?: string): [number, unknown] {
    const at = `${method} ${url.pathname}`;
    const now = Date.now();
    const only = (value: Body | null, keys: string[]): Body => {
      if (!value || Object.keys(value).sort().join() !== [...keys].sort().join()) throw new Refusal("unsupported_operation", `Wrong fields: ${Object.keys(value ?? {})}`);
      return value;
    };
    const signedBy = (publicKey: string, text: string, signature: string) =>
      crypto.verify("sha256", Buffer.from(text), { key: crypto.createPublicKey({ key: Buffer.from(publicKey, "base64url"), format: "der", type: "spki" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));

    if (at === "POST /v1/auth/challenge") {
      const b = only(body, ["provider", "purpose", "deviceId"]);
      const [challengeId, nonce] = [`ch_${crypto.randomUUID()}`, `n_${crypto.randomBytes(32).toString("base64url")}`];
      this.challenges.set(challengeId, { provider: b.provider, purpose: b.purpose, nonce, deviceId: b.deviceId });
      return [200, { challengeId, nonce, expiresAt: now + 600_000 }];
    }
    /** Who the provider vouches for: the test puts the name in the code or token. */
    const prove = (b: Body, purpose: string, device: { id: string; publicKey: string }): { provider: ProProvider; subjectRef: string } => {
      const challenge = this.challenges.get(b.challengeId);
      this.challenges.delete(b.challengeId);
      if (!challenge || challenge.purpose !== purpose || challenge.deviceId !== device.id || challenge.provider !== b.proof.provider) throw new Refusal("unauthenticated", "This sign-in expired. Start again.");
      if (!signedBy(device.publicKey, ["feynest-cloud-bind-v1", purpose, b.challengeId, challenge.nonce, device.id].join("\n"), b.deviceSignature)) throw new Refusal("unauthenticated", "This device couldn't prove its key");
      if (b.proof.provider === "github") {
        const p = only(b.proof, ["provider", "code", "codeVerifier", "redirectUri"]);
        if (!p.codeVerifier.startsWith(challenge.nonce) || p.codeVerifier.length > 128) throw new Refusal("provider_reauth", "Sign-in couldn't be checked: wrong verifier");
        const [who, s256] = p.code.split("~");
        if (crypto.createHash("sha256").update(p.codeVerifier).digest("base64url") !== s256) throw new Refusal("provider_reauth", "Sign-in couldn't be checked: GitHub refused the code");
        return { provider: "github", subjectRef: `github-${who}` };
      }
      const p = only(b.proof, b.proof.provider === "apple" ? ["provider", "idToken", "authorizationCode"] : ["provider", "idToken"]);
      const [who, nonce] = p.idToken.split("~");
      if (nonce !== challenge.nonce) throw new Refusal("provider_reauth", "Sign-in couldn't be checked: wrong nonce");
      return { provider: p.provider, subjectRef: `${p.provider}-${who}` };
    };

    if (at === "POST /v1/auth/sign-in") {
      const b = only(body, ["challengeId", "proof", "device", "deviceSignature"]);
      const d = only(b.device, ["publicKey", "name", "kind"]);
      const deviceId = crypto.createHash("sha256").update(Buffer.from(d.publicKey, "base64url")).digest("base64url");
      const who = prove(b, "sign_in", { id: deviceId, publicKey: d.publicKey });
      let account = [...this.accounts.values()].find((a) => a.identities.some((i) => i.subjectRef === who.subjectRef));
      if (!account) {
        account = { id: `acct_${this.accounts.size + 1}`, identities: [{ ...who, linkedAt: now }], devices: [] };
        this.accounts.set(account.id, account);
      }
      if (!account.devices.some((known) => known.deviceId === deviceId))
        account.devices.push({ deviceId, deviceGrantId: "dg", publicKey: d.publicKey, name: d.name, kind: d.kind, enrollment: account.devices.length ? "untrusted" : "trusted_device", addedAt: now, lastSeenAt: now, current: false });
      const s: Session = { token: `fs_${crypto.randomBytes(32).toString("base64url")}`, sessionId: `ses_${crypto.randomUUID()}`, accountId: account.id, deviceId, freshAt: now };
      this.sessions.push(s);
      return [200, { token: s.token, session: this.view(s) }];
    }
    const receipt = /^GET \/v1\/account\/deletions\/(del_\w+)$/.exec(at);
    if (receipt) return [200, this.deletion];

    const s = this.sessions.find((x) => x.token === token);
    if (!s) throw new Refusal("unauthenticated", "Sign in again");
    const account = this.accounts.get(s.accountId)!;
    const device = account.devices.find((d) => d.deviceId === s.deviceId)!;
    const fresh = () => {
      if (now - s.freshAt > 600_000) throw new Refusal("provider_reauth", "Sign in again to do this");
    };
    const trusted = () => {
      if (device.enrollment !== "trusted_device") throw new Refusal("forbidden", "Approve this device first");
    };
    if (at === "GET /v1/session") return [200, this.view(s)];
    if (at === "POST /v1/session/refresh") {
      const b = only(body, ["signedAt", "signature"]);
      if (!signedBy(device.publicKey, ["feynest-cloud-refresh-v1", s.sessionId, String(b.signedAt)].join("\n"), b.signature)) throw new Refusal("unauthenticated", "This device couldn't prove its key");
      s.token = `fs_${crypto.randomBytes(32).toString("base64url")}`;
      return [200, { token: s.token, session: this.view(s) }];
    }
    if (at === "POST /v1/session/sign-out") {
      this.sessions = this.sessions.filter((x) => x !== s);
      return [200, { signedOut: true }];
    }
    if (at === "POST /v1/auth/reauth") {
      const who = prove(only(body, ["challengeId", "proof", "deviceSignature"]), "reauth", { id: device.deviceId, publicKey: device.publicKey });
      if (!account.identities.some((i) => i.subjectRef === who.subjectRef)) throw new Refusal("forbidden", "That sign-in belongs to a different account");
      s.freshAt = now;
      return [200, { freshAuthAt: now }];
    }
    if (at === "POST /v1/auth/link") {
      trusted(); fresh();
      const who = prove(only(body, ["challengeId", "proof", "deviceSignature"]), "link", { id: device.deviceId, publicKey: device.publicKey });
      account.identities.push({ ...who, linkedAt: now });
      return [200, this.view(s)];
    }
    const identity = /^DELETE \/v1\/identities\/(\w+)\/([\w-]+)$/.exec(at);
    if (identity) {
      trusted(); fresh();
      if (account.identities.length < 2) throw new Refusal("conflict", "Keep at least one way to sign in");
      account.identities = account.identities.filter((i) => !(i.provider === identity[1] && i.subjectRef === identity[2]));
      return [200, this.view(s)];
    }
    if (at === "GET /v1/devices") return [200, { devices: account.devices.map((d) => ({ ...d, current: d.deviceId === s.deviceId })) }];
    const act = /^POST \/v1\/devices\/([\w-]+)\/(approve|revoke)$/.exec(at);
    if (act) {
      const target = account.devices.find((d) => d.deviceId === act[1]);
      if (!target) throw new Refusal("forbidden", "No such device", 404);
      if (act[2] === "revoke") {
        if (device.enrollment !== "trusted_device") fresh();
        account.devices = account.devices.filter((d) => d !== target);
        return [200, { deviceId: target.deviceId, revoked: true, localPairing: "unchanged" }];
      }
      trusted();
      const b = only(body, ["signedAt", "signature"]);
      if (!signedBy(device.publicKey, ["feynest-cloud-approve-device-v1", account.id, target.deviceId, device.deviceId, String(b.signedAt)].join("\n"), b.signature)) throw new Refusal("forbidden", "The approval wasn't signed by this device");
      target.enrollment = "trusted_device";
      return [200, { deviceId: target.deviceId, enrollment: "trusted_device" }];
    }

    if (at === "GET /v1/entitlements")
      return [200, { accountId: account.id, revision: 1, asOf: now, grants: this.grants, features: [], quotas: { artifactBytes: 0, voiceConnectedMsPerPeriod: 0, awayInboxItems: 0, awayInboxTtlMs: 0 }, recovery: { state: "not_needed", exportUntil: null } }];
    if (at === "GET /v1/billing/summary") return [200, { ...this.summary, accountId: account.id }];
    if (at === "POST /v1/billing/checkout/paddle") {
      if (body) throw new Refusal("unsupported_operation", "No body");
      if (this.grants.some((g) => g.status === "revoked" && g.willRenew)) throw new Refusal("conflict", "Your refunded plan on the web is still set to renew. Cancel it there first, so you aren't charged twice.");
      if (this.summary.status === "active") throw new Refusal("conflict", "You already have Pro on the web. Manage it there.");
      this.checkout ??= { id: "txn_1" };
      return [200, { checkoutId: "co_1", store: "paddle", url: `https://pay.example/checkout?_ptxn=${this.checkout.id}`, transactionId: this.checkout.id, expiresAt: now + 1_800_000 }];
    }
    if (at === "POST /v1/billing/checkout/cancel") {
      const cancelled = this.checkout !== null;
      this.checkout = null;
      return [200, { cancelled }];
    }
    if (at === "POST /v1/billing/portal/paddle") {
      if (!this.grants.some((g) => g.source === "paddle")) throw new Refusal("forbidden", "There's no web subscription on this account", 404);
      return [200, { url: "https://portal.example/c", updateCardUrl: "https://portal.example/s/card" }];
    }
    if (at === "GET /v1/billing/history") {
      const from = Number(url.searchParams.get("cursor")?.split(":")[1] ?? 0);
      const limit = Number(url.searchParams.get("limit"));
      const items = this.history.slice(from, from + limit);
      return [200, { items, nextCursor: from + limit < this.history.length ? `${now}:${from + limit}` : null }];
    }
    const charge = /^GET \/v1\/billing\/receipts\/(.+)$/.exec(at);
    if (charge) return [200, { type: "paddle_invoice_pdf", url: `https://invoices.example/${decodeURIComponent(charge[1])}.pdf` }];
    const store = this.appStore ? { cancelAt: "https://apps.apple.com/account/subscriptions" } : null;
    if (at === "GET /v1/account/deletion-preview") return [200, { artifacts: this.onlyInCloud + 1, onlyInCloud: this.onlyInCloud, onlyInCloudBytes: this.onlyInCloud * 1_000_000, appStoreSubscription: store }];
    if (at === "POST /v1/account/delete") {
      fresh();
      const b = only(body, ["confirm", "losesOnlyInCloud"]);
      if (b.confirm !== "delete my account") throw new Refusal("unsupported_operation", "Confirm the deletion");
      if (b.losesOnlyInCloud !== this.onlyInCloud) throw new Refusal("conflict", `${this.onlyInCloud} artifacts are only in the cloud. Download them first, or confirm that they go too.`);
      this.accounts.delete(account.id);
      this.sessions = this.sessions.filter((x) => x.accountId !== account.id);
      return [202, { receiptId: "del_abc123", state: "deleting", appStoreSubscription: store }];
    }
    throw new Refusal("unsupported_operation", `No such route: ${at}`, 404);
  }
  private view(s: Session) {
    const account = this.accounts.get(s.accountId)!;
    return {
      accountId: account.id, sessionId: s.sessionId, deviceId: s.deviceId, expiresAt: Date.now() + 30 * DAY, identities: account.identities, enrollment: account.devices.find((d) => d.deviceId === s.deviceId)!.enrollment,
      capabilities: { schema: "feynest/capabilities/v1", protocols: { cloud: [1], execution: [1], outbox: [1] }, features: [] },
    };
  }
}
