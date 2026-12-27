/**
 * The person's Feynest account on this Mac: signing in, their plan, their
 * devices, and deleting the account. Tokens and the addresses it opens stay
 * here; the window only gets `ProState`.
 *
 * Nothing runs until the person signs in, and nothing in Feynest waits for it.
 */

import {
  APP_STORE_SUBSCRIPTIONS_URL,
  DELETE_ACCOUNT_CONFIRMATION,
  approveDeviceSigningString,
  bindSigningString,
  refreshSigningString,
  refundedStillRenewing,
  type AccountDeletionV1,
  type AccountDeviceV1,
  type AccountSessionV1,
  type AuthChallengeV1,
  type AuthPurposeV1,
  type BillingHistoryPageV1,
  type BillingSummaryV1,
  type DeletionPreviewV1,
  type DeletionStateV1,
  type EntitlementsV1,
  type PaddleCheckoutV1,
  type ProBillingPage,
  type ProDevice,
  type ProProvider,
  type ProState,
  type RefundedRenewing,
} from "../../shared/pro-account";
import { CloudApi, isRecord, type CloudRequest, type FetchLike } from "./cloud-api";
import { configuredProviders, type ProConfig } from "./config";
import type { DeviceSigner } from "./device-signer";
import { ProClientError } from "./error";
import { proveIdentity } from "./oauth";
import { ProSessionStore, type SecretBox } from "./session-store";

const DAY_MS = 86_400_000;
/** Sessions last 30 days; a week-old one is traded for a new one. */
const REFRESH_AFTER_MS = 7 * DAY_MS;
/** The person is likely paying right now, then more likely to have wandered off. */
const CHECKOUT_POLL_MS = 4_000;
const CHECKOUT_SLOW_POLL_MS = 20_000;
const CHECKOUT_FAST_POLLS = 45;
/** The cloud calls a sign-in fresh for ten minutes; a little less, so it doesn't run out in the browser. */
const FRESH_MS = 8 * 60_000;

export interface ProServiceDeps {
  dir: string;
  config: ProConfig;
  secrets: SecretBox;
  /** This Mac's existing device key; null while it can't be read. */
  signer: () => DeviceSigner | null;
  deviceName: () => string;
  deviceKind?: "mac" | "host" | "other";
  openExternal: (url: string) => Promise<void>;
  changed: (state: ProState) => void;
  /** Brings Feynest back to the front once the browser is done. */
  returned?: () => void;
  fetchImpl?: FetchLike;
  now?: () => number;
  checkoutPollMs?: number;
  signInTimeoutMs?: number;
}

const hasSession = (b: Record<string, unknown>) =>
  typeof b.accountId === "string" && typeof b.sessionId === "string" && Array.isArray(b.identities) && (b.enrollment === "trusted_device" || b.enrollment === "untrusted");
const hasTokenAndSession = (b: Record<string, unknown>) => typeof b.token === "string" && isRecord(b.session) && hasSession(b.session);
const hasSummary = (b: Record<string, unknown>) => typeof b.status === "string" && isRecord(b.usage) && isRecord(b.usage.voice) && isRecord(b.usage.artifacts);
const hasList = (key: string) => (b: Record<string, unknown>) => Array.isArray(b[key]);
const hasUrl = (b: Record<string, unknown>) => typeof b.url === "string";

/** Addresses the cloud gives us are opened only when they're https. */
function httpsUrl(raw: string): string {
  try {
    if (new URL(raw).protocol === "https:") return raw;
  } catch {
    // Falls through.
  }
  throw new ProClientError("bad_reply", "The Feynest cloud gave an address Feynest won't open.");
}
const toDevice = ({ deviceId, name, kind, enrollment, addedAt, lastSeenAt, current }: AccountDeviceV1): ProDevice => ({ deviceId, name, kind, enrollment, addedAt, lastSeenAt, current });

export class ProService {
  private readonly api: CloudApi | null;
  private readonly store: ProSessionStore;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  private summary: BillingSummaryV1 | null = null;
  private refundedRenewing: RefundedRenewing | null = null;
  private devices: ProDevice[] = [];
  private checkedAt: number | null = null;
  private signIn: { provider: ProProvider; purpose: AuthPurposeV1; abort: AbortController } | null = null;
  private checkout: { expiresAt: number; polls: number } | null = null;
  private checkoutTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshing: Promise<void> | null = null;
  /** When this session last proved who the person is, as far as this run of Feynest knows. */
  private freshAt = 0;
  private stopped = false;

  constructor(private readonly deps: ProServiceDeps) {
    this.fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = deps.now ?? Date.now;
    this.api = deps.config.apiUrl ? new CloudApi(deps.config.apiUrl, this.fetchImpl) : null;
    this.store = new ProSessionStore(deps.dir, deps.config.apiUrl ?? "", deps.secrets);
  }

  state(): ProState {
    const held = this.store.session;
    return {
      providers: configuredProviders(this.deps.config),
      account: held ? { accountId: held.session.accountId, enrollment: held.session.enrollment, identities: held.session.identities } : null,
      summary: this.summary,
      refundedRenewing: this.refundedRenewing,
      devices: this.devices,
      signingIn: this.signIn ? { provider: this.signIn.provider, purpose: this.signIn.purpose } : null,
      checkout: this.checkout ? { expiresAt: this.checkout.expiresAt } : null,
      deletion: this.store.deletion,
      checkedAt: this.checkedAt,
    };
  }

  /** On quit. */
  stop(): void {
    this.stopped = true;
    this.signIn?.abort.abort();
    this.endCheckout();
  }

  /** At launch, for someone signed in or waiting on a deletion. Nobody else's Mac contacts the cloud. */
  start(): void {
    if (this.api && (this.store.session || this.store.deletion?.state === "deleting")) void this.refresh().catch(() => {});
  }

  // ── Signing in ────────────────────────────────────────────────────

  async signInWith(provider: ProProvider): Promise<ProState> {
    if (this.store.session) throw new ProClientError("invalid", "You're already signed in.");
    this.store.assertCanStore();
    const signer = this.signer();
    await this.prove(provider, "sign_in", async (bound) => {
      const got = await this.cloud().call<{ token: string; session: AccountSessionV1 }>(
        { method: "POST", path: "/v1/auth/sign-in", body: { ...bound, device: { publicKey: signer.publicKey, name: this.deviceName(), kind: this.deps.deviceKind ?? "mac" } } },
        hasTokenAndSession,
      );
      this.forget();
      this.store.setSession({ token: got.token, session: got.session, issuedAt: this.now() });
      this.freshAt = this.now();
    });
    // Signed in either way; a plan that couldn't be read shows as not checked yet.
    await this.refresh().catch(() => {});
    return this.state();
  }

  async reauth(provider: ProProvider): Promise<ProState> {
    this.held();
    await this.prove(provider, "reauth", async (bound) => {
      await this.authed({ method: "POST", path: "/v1/auth/reauth", body: bound }, (b) => typeof b.freshAuthAt === "number");
      this.freshAt = this.now();
    });
    return this.state();
  }

  async link(provider: ProProvider): Promise<ProState> {
    this.held();
    // Said before the browser opens, not after the person has been through it.
    if (this.now() - this.freshAt > FRESH_MS) throw new ProClientError("provider_reauth", "Confirm it's you first.");
    await this.prove(provider, "link", async (bound) => {
      this.keepSession(await this.authed<AccountSessionV1>({ method: "POST", path: "/v1/auth/link", body: bound }, hasSession));
    });
    return this.state();
  }

  cancelSignIn(): ProState {
    this.signIn?.abort.abort();
    return this.state();
  }

  async unlink(provider: ProProvider, subjectRef: string): Promise<ProState> {
    this.keepSession(await this.authed<AccountSessionV1>({ method: "DELETE", path: `/v1/identities/${provider}/${encodeURIComponent(subjectRef)}` }, hasSession));
    return this.emit();
  }

  /** Signs out here even when the cloud can't be told; that session then runs out on its own. */
  async signOut(): Promise<ProState> {
    const held = this.store.session;
    this.signIn?.abort.abort();
    this.endCheckout();
    this.forget();
    this.store.setSession(null);
    if (held && this.api) await this.api.call({ method: "POST", path: "/v1/session/sign-out", token: held.token }, (b) => b.signedOut === true).catch(() => {});
    return this.emit();
  }

  /** Challenge, browser, then `finish` with the proof bound to this device's key. One at a time. */
  private async prove(provider: ProProvider, purpose: AuthPurposeV1, finish: (bound: Record<string, unknown>) => Promise<void>): Promise<void> {
    if (this.signIn) throw new ProClientError("busy", "A sign-in is already open in your browser.");
    if (!configuredProviders(this.deps.config)[provider]) throw new ProClientError("not_configured", "This sign-in isn't set up in this version of Feynest.");
    const signer = this.signer();
    const abort = new AbortController();
    const mine = { provider, purpose, abort };
    this.signIn = mine;
    this.emit();
    try {
      const challenge = await this.cloud().call<AuthChallengeV1>(
        { method: "POST", path: "/v1/auth/challenge", body: { provider, purpose, deviceId: signer.deviceId } },
        (b) => typeof b.challengeId === "string" && typeof b.nonce === "string",
      );
      const proof = await proveIdentity({
        provider, nonce: challenge.nonce, config: this.deps.config, openExternal: this.deps.openExternal, fetchImpl: this.fetchImpl, signal: abort.signal,
        ...(this.deps.signInTimeoutMs ? { timeoutMs: this.deps.signInTimeoutMs } : {}),
      });
      if (abort.signal.aborted) throw new ProClientError("cancelled", "Sign-in was cancelled.");
      this.deps.returned?.();
      await finish({
        challengeId: challenge.challengeId,
        proof,
        deviceSignature: signer.sign(bindSigningString({ purpose, challengeId: challenge.challengeId, nonce: challenge.nonce, deviceId: signer.deviceId })),
      });
    } catch (error) {
      // Here it means the provider's proof was turned down, not that the person has to confirm who they are.
      if (error instanceof ProClientError && error.code === "provider_reauth") {
        this.freshAt = 0;
        throw new ProClientError("provider_failed", error.message);
      }
      throw error;
    } finally {
      if (this.signIn === mine) this.signIn = null;
      this.emit();
    }
  }

  // ── Plan and devices ──────────────────────────────────────────────

  /** Asks the cloud for everything on the page. Calls made meanwhile share the one answer. */
  async refresh(): Promise<ProState> {
    this.refreshing ??= this.readAll().finally(() => {
      this.refreshing = null;
    });
    await this.refreshing;
    return this.state();
  }

  private async readAll(): Promise<void> {
    await this.checkDeletion();
    if (!this.store.session) return;
    await this.renewSession();
    const [session, summary, entitlements, devices] = await Promise.all([
      this.authed<AccountSessionV1>({ method: "GET", path: "/v1/session" }, hasSession),
      this.authed<BillingSummaryV1>({ method: "GET", path: "/v1/billing/summary" }, hasSummary),
      this.authed<EntitlementsV1>({ method: "GET", path: "/v1/entitlements" }, hasList("grants")),
      this.authed<{ devices: AccountDeviceV1[] }>({ method: "GET", path: "/v1/devices" }, hasList("devices")),
    ]);
    // Signed out, or in as someone else, while these were on their way.
    if (this.store.session?.session.accountId !== summary.accountId) return;
    this.keepSession(session);
    this.summary = summary;
    this.refundedRenewing = refundedStillRenewing(entitlements);
    this.devices = devices.devices.map(toDevice);
    this.checkedAt = this.now();
    if (this.checkout && (summary.status === "active" || this.checkout.expiresAt <= this.now())) this.endCheckout();
    this.emit();
  }

  private async renewSession(): Promise<void> {
    const held = this.store.session;
    if (!held || this.now() - held.issuedAt < REFRESH_AFTER_MS) return;
    const signedAt = this.now();
    const signature = this.signer().sign(refreshSigningString({ sessionId: held.session.sessionId, signedAt }));
    const got = await this.authed<{ token: string; session: AccountSessionV1 }>({ method: "POST", path: "/v1/session/refresh", body: { signedAt, signature } }, hasTokenAndSession);
    if (this.store.session?.token === held.token) this.store.setSession({ token: got.token, session: got.session, issuedAt: signedAt });
  }

  async approveDevice(deviceId: string): Promise<ProState> {
    const { session } = this.held();
    const signedAt = this.now();
    const signature = this.signer().sign(approveDeviceSigningString({ accountId: session.accountId, deviceId, approverId: session.deviceId, signedAt }));
    await this.authed({ method: "POST", path: `/v1/devices/${encodeURIComponent(deviceId)}/approve`, body: { signedAt, signature } }, (b) => b.enrollment === "trusted_device");
    return this.readDevices();
  }

  /** Signs that device out of the account. Its QR pairing with this Mac is separate and stays. */
  async revokeDevice(deviceId: string): Promise<ProState> {
    if (deviceId === this.held().session.deviceId) throw new ProClientError("invalid", "Sign out to remove this Mac.");
    await this.authed({ method: "POST", path: `/v1/devices/${encodeURIComponent(deviceId)}/revoke` }, (b) => b.revoked === true);
    return this.readDevices();
  }

  private async readDevices(): Promise<ProState> {
    const { devices } = await this.authed<{ devices: AccountDeviceV1[] }>({ method: "GET", path: "/v1/devices" }, hasList("devices"));
    if (this.store.session) this.devices = devices.map(toDevice);
    return this.emit();
  }

  // ── Billing ───────────────────────────────────────────────────────

  /** Opens Paddle's checkout in the browser and watches for the plan to turn on. */
  async startCheckout(): Promise<ProState> {
    const made = await this.authed<PaddleCheckoutV1>({ method: "POST", path: "/v1/billing/checkout/paddle" }, (b) => hasUrl(b) && typeof b.expiresAt === "number");
    await this.deps.openExternal(httpsUrl(made.url));
    this.endCheckout();
    this.checkout = { expiresAt: made.expiresAt, polls: 0 };
    this.watchCheckout();
    return this.emit();
  }

  async cancelCheckout(): Promise<ProState> {
    try {
      await this.authed({ method: "POST", path: "/v1/billing/checkout/cancel" }, (b) => typeof b.cancelled === "boolean");
    } catch (error) {
      // It turned out to be paid already: show the plan rather than the refusal.
      if (!(error instanceof ProClientError) || error.code !== "conflict") throw error;
      await this.refresh();
    }
    this.endCheckout();
    return this.emit();
  }

  private watchCheckout(): void {
    const open = this.checkout;
    if (!open || this.stopped) return;
    const fast = this.deps.checkoutPollMs ?? CHECKOUT_POLL_MS;
    const wait = open.polls < CHECKOUT_FAST_POLLS ? fast : Math.max(fast, CHECKOUT_SLOW_POLL_MS);
    this.checkoutTimer = setTimeout(() => {
      open.polls += 1;
      void this.refresh()
        .catch(() => {})
        .finally(() => {
          if (this.checkout !== open) return;
          if (open.expiresAt > this.now() && this.store.session) return this.watchCheckout();
          this.endCheckout();
          this.emit();
        });
    }, wait);
    this.checkoutTimer.unref?.();
  }
  private endCheckout(): void {
    if (this.checkoutTimer) clearTimeout(this.checkoutTimer);
    this.checkoutTimer = null;
    this.checkout = null;
  }

  /** Paddle's own pages. Their addresses are signed and short-lived, so a new one is asked for each time. */
  async openBilling(page: ProBillingPage): Promise<null> {
    const portal = await this.authed<{ url: string; updateCardUrl: string | null }>({ method: "POST", path: "/v1/billing/portal/paddle" }, hasUrl);
    await this.deps.openExternal(httpsUrl((page === "update_card" && portal.updateCardUrl) || portal.url));
    return null;
  }

  async openAppStoreSubscriptions(): Promise<null> {
    await this.deps.openExternal(APP_STORE_SUBSCRIPTIONS_URL);
    return null;
  }

  history(cursor?: string): Promise<BillingHistoryPageV1> {
    return this.authed<BillingHistoryPageV1>({ method: "GET", path: `/v1/billing/history?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}` }, hasList("items"));
  }

  async openReceipt(chargeId: string): Promise<null> {
    const receipt = await this.authed<{ url: string }>({ method: "GET", path: `/v1/billing/receipts/${encodeURIComponent(chargeId)}` }, hasUrl);
    await this.deps.openExternal(httpsUrl(receipt.url));
    return null;
  }

  // ── Deleting the account ──────────────────────────────────────────

  previewDeletion(): Promise<DeletionPreviewV1> {
    return this.authed<DeletionPreviewV1>({ method: "GET", path: "/v1/account/deletion-preview" }, (b) => typeof b.artifacts === "number" && typeof b.onlyInCloud === "number");
  }

  /** `losesOnlyInCloud` is the count the person was shown; the cloud refuses if it has changed since. */
  async deleteAccount(losesOnlyInCloud: number): Promise<ProState> {
    let gone: AccountDeletionV1;
    try {
      gone = await this.authed<AccountDeletionV1>({ method: "POST", path: "/v1/account/delete", body: { confirm: DELETE_ACCOUNT_CONFIRMATION, losesOnlyInCloud } }, (b) => typeof b.receiptId === "string");
    } catch (error) {
      if (error instanceof ProClientError && (error.code === "offline" || error.code === "bad_reply"))
        throw new ProClientError("outcome_unknown", "Feynest didn't hear back, so the deletion may or may not have started.");
      throw error;
    }
    this.endCheckout();
    this.forget();
    this.store.deleted({ receiptId: gone.receiptId, state: gone.state === "deleted" ? "deleted" : "deleting", requestedAt: this.now(), completedAt: null, appStoreSubscription: gone.appStoreSubscription != null });
    return this.emit();
  }

  dismissDeletion(): ProState {
    this.store.setDeletion(null);
    return this.emit();
  }

  /** Works signed out: the receipt is all it needs. */
  private async checkDeletion(): Promise<void> {
    const receipt = this.store.deletion;
    if (!receipt || receipt.state === "deleted") return;
    const now = await this.cloud().call<{ state: DeletionStateV1; completedAt: number | null }>(
      { method: "GET", path: `/v1/account/deletions/${encodeURIComponent(receipt.receiptId)}` },
      (b) => b.state === "deleting" || b.state === "deleted",
    );
    if (now.state === receipt.state || this.store.deletion?.receiptId !== receipt.receiptId) return;
    this.store.setDeletion({ ...receipt, state: now.state, completedAt: now.completedAt });
    this.emit();
  }

  // ── Shared ────────────────────────────────────────────────────────

  private cloud(): CloudApi {
    if (!this.api) throw new ProClientError("not_configured", "The Feynest cloud is turned off in this copy of Feynest.");
    return this.api;
  }
  private signer(): DeviceSigner {
    const signer = this.deps.signer();
    if (!signer) throw new ProClientError("secure_storage", "This Mac's device key couldn't be read.");
    return signer;
  }
  private deviceName(): string {
    return this.deps.deviceName().replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) || "Mac";
  }
  private held() {
    const held = this.store.session;
    if (!held) throw new ProClientError("not_signed_in", "Sign in first.");
    return held;
  }

  /** As the signed-in account. A session the cloud no longer takes signs this Mac out. */
  private async authed<T>(request: Omit<CloudRequest, "token">, check: (body: Record<string, unknown>) => boolean): Promise<T> {
    const { token } = this.held();
    try {
      return await this.cloud().call<T>({ ...request, token }, check);
    } catch (error) {
      if (!(error instanceof ProClientError) || error.code !== "unauthenticated") throw error;
      const now = this.store.session?.token;
      // Another call traded the token for a new one while this was on its way.
      if (now && now !== token) return this.cloud().call<T>({ ...request, token: now }, check);
      if (now) {
        this.endCheckout();
        this.forget();
        this.store.setSession(null);
        this.emit();
      }
      throw error;
    }
  }

  private keepSession(session: AccountSessionV1): void {
    const held = this.store.session;
    if (!held || held.session.sessionId !== session.sessionId || JSON.stringify(held.session) === JSON.stringify(session)) return;
    this.store.setSession({ ...held, session });
  }
  private forget(): void {
    this.freshAt = 0;
    this.summary = null;
    this.refundedRenewing = null;
    this.devices = [];
    this.checkedAt = null;
  }
  private emit(): ProState {
    const state = this.state();
    if (!this.stopped) this.deps.changed(state);
    return state;
  }
}
