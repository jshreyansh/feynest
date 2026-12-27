/**
 * Feynest Pro on the desktop: what the Feynest cloud answers, and what the
 * window gets to see of it. The `…V1` types mirror the cloud's own contract
 * (feynest-cloud/contracts/cloud-protocol.ts) field for field.
 *
 * Feynest itself, pairing a phone by QR code and the always-on host need no
 * account. Nothing here gates them.
 */

export const PRO_PRICE_USD = 5;
export const PRO_VOICE_MINUTES = 60;
export const APP_STORE_SUBSCRIPTIONS_URL = "https://apps.apple.com/account/subscriptions";

type Id = string;
type UnixMs = number;

// ── The cloud's contract ────────────────────────────────────────────

export type CloudErrorCodeV1 =
  | "unsupported_version"
  | "unsupported_operation"
  | "unauthenticated"
  | "forbidden"
  | "stale_epoch"
  | "intent_expired"
  | "conflict"
  | "quota_exceeded"
  | "provider_reauth"
  | "retryable";

export type CloudReplyV1<T> =
  | { schema: "feynest/cloud/v1"; requestId: Id; ok: true; body: T }
  | { schema: "feynest/cloud/v1"; requestId: Id; ok: false; error: { code: CloudErrorCodeV1; message: string; retryAfterMs?: number } };

export const PRO_PROVIDERS = ["apple", "google", "github"] as const;
export type ProProvider = (typeof PRO_PROVIDERS)[number];
export type AuthPurposeV1 = "sign_in" | "reauth" | "link";

export interface AuthIdentityV1 {
  provider: ProProvider;
  subjectRef: Id;
  linkedAt: UnixMs;
}
export type EnrollmentV1 = "untrusted" | "trusted_device";
export interface AccountSessionV1 {
  accountId: Id;
  sessionId: Id;
  deviceId: Id;
  expiresAt: UnixMs;
  identities: AuthIdentityV1[];
  enrollment: EnrollmentV1;
  capabilities: { schema: "feynest/capabilities/v1"; protocols: { cloud: number[]; execution: number[]; outbox: number[] }; features: string[] };
}
export interface AuthChallengeV1 {
  challengeId: Id;
  nonce: string;
  expiresAt: UnixMs;
}
export type AuthProofV1 =
  | { provider: "github"; code: string; codeVerifier: string; redirectUri: string }
  | { provider: "apple"; idToken: string; authorizationCode: string }
  | { provider: "google"; idToken: string };

export type AccountDeviceKindV1 = "mac" | "phone" | "host" | "other";
export interface AccountDeviceV1 {
  deviceId: Id;
  deviceGrantId: Id;
  publicKey: string;
  name: string;
  kind: AccountDeviceKindV1;
  enrollment: EnrollmentV1;
  addedAt: UnixMs;
  lastSeenAt: UnixMs;
  current: boolean;
}

export type ProFeatureV1 = "artifact_sync" | "artifact_offload" | "voice_metered" | "away_inbox";
export type BillingStoreV1 = "paddle" | "revenuecat_app_store";
export interface BillingGrantV1 {
  grantId: Id;
  source: BillingStoreV1;
  sourceCustomerRef: Id;
  sourceSubscriptionRef: Id;
  productId: Id;
  entitlement: "pro";
  environment: "production" | "sandbox";
  status: "active" | "grace" | "expired" | "revoked";
  currentPeriod: { startsAt: UnixMs; endsAt: UnixMs };
  accessUntil: UnixMs;
  willRenew: boolean;
  cancelledAt: UnixMs | null;
  sourceUpdatedAt: UnixMs;
}
export interface EntitlementsV1 {
  accountId: Id;
  revision: number;
  asOf: UnixMs;
  grants: BillingGrantV1[];
  features: ProFeatureV1[];
  quotas: { artifactBytes: number; voiceConnectedMsPerPeriod: number; awayInboxItems: number; awayInboxTtlMs: number };
  recovery: { state: "not_needed" | "export_only" | "expired"; exportUntil: UnixMs | null };
}

export type PlanStatusV1 = "free" | "active" | "grace" | "billing_issue" | "cancelled_active" | "export_only" | "expired";
export type RecoveryActionV1 = "update_card" | "open_app_store_subscriptions" | "download_artifacts" | "resubscribe";
export type RecoveryBannerCodeV1 =
  | "payment_failed_grace"
  | "payment_failed_no_access"
  | "cancelled_active"
  | "export_window"
  | "export_window_ended"
  | "duplicate_subscription";
export interface RecoveryBannerV1 {
  code: RecoveryBannerCodeV1;
  severity: "info" | "warning" | "critical";
  title: string;
  message: string;
  actions: RecoveryActionV1[];
  deadline: UnixMs | null;
  offloaded: { count: number; bytes: number };
}
export interface BillingSummaryV1 {
  accountId: Id;
  asOf: UnixMs;
  status: PlanStatusV1;
  store: BillingStoreV1 | null;
  productId: Id | null;
  willRenew: boolean;
  renewsAt: UnixMs | null;
  accessUntil: UnixMs | null;
  graceEndsAt: UnixMs | null;
  cancelledAt: UnixMs | null;
  exportUntil: UnixMs | null;
  banner: RecoveryBannerV1 | null;
  usage: {
    voice: { periodId: Id | null; usedMs: number; reservedMs: number; limitMs: number; remainingMs: number; resetsAt: UnixMs | null };
    artifacts: { usedBytes: number; limitBytes: number; count: number; offloadedCount: number; offloadedBytes: number };
  };
}
export type BillingHistoryKindV1 = "purchase" | "renewal" | "failed_charge" | "refund" | "chargeback";
export interface BillingHistoryItemV1 {
  id: Id;
  store: BillingStoreV1;
  kind: BillingHistoryKindV1;
  occurredAt: UnixMs;
  /** In the currency's smallest unit; a refund is negative. */
  amountMinor: number | null;
  currency: string | null;
  receipt: { type: "paddle_invoice_pdf"; path: string } | { type: "app_store_subscriptions"; url: string } | null;
}
export interface BillingHistoryPageV1 {
  items: BillingHistoryItemV1[];
  nextCursor: string | null;
}
export interface PaddleCheckoutV1 {
  checkoutId: Id;
  store: "paddle";
  url: string;
  transactionId: Id;
  expiresAt: UnixMs;
}
export interface DeletionPreviewV1 {
  artifacts: number;
  onlyInCloud: number;
  onlyInCloudBytes: number;
  appStoreSubscription: { cancelAt: string } | null;
}
export type DeletionStateV1 = "deleting" | "deleted";
export interface AccountDeletionV1 {
  receiptId: Id;
  state: DeletionStateV1;
  appStoreSubscription: { cancelAt: string } | null;
}
export const DELETE_ACCOUNT_CONFIRMATION = "delete my account";

// ── What the device signs ───────────────────────────────────────────

export const bindSigningString = (o: { purpose: AuthPurposeV1; challengeId: string; nonce: string; deviceId: string }): string =>
  ["feynest-cloud-bind-v1", o.purpose, o.challengeId, o.nonce, o.deviceId].join("\n");
export const refreshSigningString = (o: { sessionId: string; signedAt: number }): string =>
  ["feynest-cloud-refresh-v1", o.sessionId, String(o.signedAt)].join("\n");
export const approveDeviceSigningString = (o: { accountId: string; deviceId: string; approverId: string; signedAt: number }): string =>
  ["feynest-cloud-approve-device-v1", o.accountId, o.deviceId, o.approverId, String(o.signedAt)].join("\n");

// ── What the window sees ────────────────────────────────────────────

/** The device list without keys or grant ids: the window needs neither. */
export type ProDevice = Pick<AccountDeviceV1, "deviceId" | "name" | "kind" | "enrollment" | "addedAt" | "lastSeenAt" | "current">;

/** The signed-in account without its session id or token, which stay in the main process. */
export interface ProAccount {
  accountId: Id;
  enrollment: EnrollmentV1;
  identities: AuthIdentityV1[];
}
/** A refund that didn't stop the store from charging again. */
export interface RefundedRenewing {
  store: BillingStoreV1;
  renewsAt: UnixMs;
}
export interface ProDeletionReceipt {
  receiptId: Id;
  state: DeletionStateV1;
  requestedAt: UnixMs;
  completedAt: UnixMs | null;
  /** The person's App Store subscription goes on until they cancel it there. */
  appStoreSubscription: boolean;
}

export type ProErrorCode =
  | CloudErrorCodeV1
  /** The cloud didn't answer. */
  | "offline"
  /** It answered with something this version can't read. */
  | "bad_reply"
  /** Feynest can't be sure whether the request went through. */
  | "outcome_unknown"
  | "not_signed_in"
  | "not_configured"
  | "cancelled"
  | "timed_out"
  | "port_in_use"
  | "provider_failed"
  | "secure_storage"
  | "busy"
  | "invalid";
export interface ProError {
  code: ProErrorCode;
  /** The cloud's own words for what went wrong, in English. */
  message: string;
}
export type ProResult<T> = { ok: true; value: T } | { ok: false; error: ProError };

export interface ProState {
  /** Which providers this build can sign in with. */
  providers: Record<ProProvider, boolean>;
  account: ProAccount | null;
  summary: BillingSummaryV1 | null;
  refundedRenewing: RefundedRenewing | null;
  devices: ProDevice[];
  /** The browser is open for this. */
  signingIn: { provider: ProProvider; purpose: AuthPurposeV1 } | null;
  /** A Paddle checkout is open in the browser. */
  checkout: { expiresAt: UnixMs } | null;
  deletion: ProDeletionReceipt | null;
  /** When the cloud last confirmed all of this; null when it hasn't since Feynest opened. */
  checkedAt: UnixMs | null;
}

export type ProBillingPage = "portal" | "update_card";

export interface ProApi {
  getState: () => Promise<ProState>;
  refresh: () => Promise<ProResult<ProState>>;
  signIn: (provider: ProProvider) => Promise<ProResult<ProState>>;
  /** Proves again who this is, for what needs a fresh sign-in. */
  reauth: (provider: ProProvider) => Promise<ProResult<ProState>>;
  linkIdentity: (provider: ProProvider) => Promise<ProResult<ProState>>;
  cancelSignIn: () => Promise<ProResult<ProState>>;
  unlinkIdentity: (provider: ProProvider, subjectRef: string) => Promise<ProResult<ProState>>;
  signOut: () => Promise<ProResult<ProState>>;
  startCheckout: () => Promise<ProResult<ProState>>;
  cancelCheckout: () => Promise<ProResult<ProState>>;
  openBilling: (page: ProBillingPage) => Promise<ProResult<null>>;
  openAppStoreSubscriptions: () => Promise<ProResult<null>>;
  listHistory: (cursor?: string) => Promise<ProResult<BillingHistoryPageV1>>;
  openReceipt: (chargeId: string) => Promise<ProResult<null>>;
  approveDevice: (deviceId: string) => Promise<ProResult<ProState>>;
  revokeDevice: (deviceId: string) => Promise<ProResult<ProState>>;
  previewDeletion: () => Promise<ProResult<DeletionPreviewV1>>;
  deleteAccount: (losesOnlyInCloud: number) => Promise<ProResult<ProState>>;
  dismissDeletion: () => Promise<ProResult<ProState>>;
  onChanged: (callback: (state: ProState) => void) => () => void;
}

/** A renewal can reach the cloud a little after the period ends. */
const RENEWAL_LAG_MS = 3_600_000;

/** The cloud refuses a new checkout while this is so: the person would pay twice. */
export function refundedStillRenewing(entitlements: EntitlementsV1): RefundedRenewing | null {
  const grant = entitlements.grants.find(
    (g) => g.status === "revoked" && g.willRenew && entitlements.asOf < g.currentPeriod.endsAt + RENEWAL_LAG_MS,
  );
  return grant ? { store: grant.source, renewsAt: grant.currentPeriod.endsAt } : null;
}

/** Whole days left, counting a started day. */
export function daysLeft(until: UnixMs, now: UnixMs): number {
  return Math.max(0, Math.ceil((until - now) / 86_400_000));
}
