import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  PRO_PROVIDERS,
  daysLeft,
  type BillingHistoryItemV1,
  type BillingSummaryV1,
  type DeletionPreviewV1,
  type PlanStatusV1,
  type ProDeletionReceipt,
  type ProDevice,
  type ProError,
  type ProProvider,
  type ProState,
} from "../../shared/pro-account";
import type { ProWords } from "../i18n/pro.en";
import { useT } from "../i18n/useT";
import { useLocaleStore, type Locale } from "../stores/localeStore";
import { useProStore, watchPro, type ProBusy, type ProStoreState } from "../stores/proStore";
import { Button, SectionHeader, StatusChip, type ChipTone } from "./ui/parts";
import { ConfirmDialog } from "./ui/ConfirmDialog";

/** Lines the heading up with the rest of the settings column. */
const HEAD = "!px-0 !pt-0";
const CARD = "rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)]";
const MINUTE_MS = 60_000;

const PROVIDER_NAME: Record<ProProvider, string> = { apple: "Apple", google: "Google", github: "GitHub" };
const STATUS_TONE: Record<PlanStatusV1, ChipTone> = {
  free: "neutral",
  active: "ok",
  grace: "warn",
  billing_issue: "err",
  cancelled_active: "neutral",
  export_only: "warn",
  expired: "neutral",
};

// ── Words and numbers ───────────────────────────────────────────────

const intlLocale = (locale: Locale) => (locale === "zh" ? "zh-CN" : "en-US");
const formatDate = (at: number, locale: Locale) => new Intl.DateTimeFormat(intlLocale(locale), { year: "numeric", month: "short", day: "numeric" }).format(at);

/** The store's amounts are in the currency's smallest unit, and not every currency has cents. */
export function formatMoney(amountMinor: number, currency: string, locale: Locale): string {
  try {
    const format = new Intl.NumberFormat(intlLocale(locale), { style: "currency", currency });
    return format.format(amountMinor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return `${amountMinor} ${currency}`;
  }
}

/** Decimal units, as the plan's 10 GB is counted. */
export function formatStored(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 || value >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const errorText = (error: ProError, w: ProWords) => w.errors[error.code] ?? w.refused(error.message);

// ── Pieces ──────────────────────────────────────────────────────────

type NoticeTone = "info" | "warn" | "err";
const NOTICE: Record<NoticeTone, string> = {
  info: "border-[var(--divider)] bg-[var(--surface-inset)]",
  warn: "border-[color-mix(in_srgb,var(--status-warn)_35%,transparent)] bg-[var(--status-warn-soft)]",
  err: "border-[color-mix(in_srgb,var(--status-err)_35%,transparent)] bg-[var(--status-err-soft)]",
};
const NOTICE_INK: Record<NoticeTone, string> = { info: "text-[var(--text-primary)]", warn: "text-[var(--status-warn-ink)]", err: "text-[var(--status-err-ink)]" };

function Notice({ tone, title, aside, actions, children, id }: { tone: NoticeTone; title?: string; aside?: string; actions?: ReactNode; children?: ReactNode; id: string }) {
  return (
    <div role={tone === "info" ? "status" : "alert"} data-pro-notice={id} className={`flex flex-col gap-2 rounded-[var(--radius-card)] border px-4 py-3 ${NOTICE[tone]}`}>
      {title && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className={`text-[length:var(--text-md)] font-semibold ${NOTICE_INK[tone]}`}>{title}</span>
          {aside && <span className={`text-[length:var(--text-sm)] font-medium tabular-nums ${NOTICE_INK[tone]}`}>{aside}</span>}
        </div>
      )}
      {children && <div className="tc-body-sm flex flex-col gap-1">{children}</div>}
      {actions && <div className="flex flex-wrap gap-2 pt-0.5">{actions}</div>}
    </div>
  );
}

function Section({ label, count, hint, action, children }: { label: string; count?: number; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <SectionHeader label={label} count={count} action={action} className={HEAD} />
      {hint && <p className="tc-meta">{hint}</p>}
      {children}
    </section>
  );
}

function Meter({ label, value, detail, share }: { label: string; value: string; detail?: string; share: number }) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <div className="flex min-w-0 flex-1 basis-[200px] flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="tc-meta">{label}</span>
        <span className="tc-body-sm tabular-nums">{value}</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-valuetext={value} className="h-1 overflow-hidden rounded-full bg-[var(--surface-inset)]">
        <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${percent}%` }} />
      </div>
      {detail && <span className="tc-meta">{detail}</span>}
    </div>
  );
}

function Points({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {items.map((item) => (
        <li key={item} className="tc-body-sm flex gap-2">
          <span aria-hidden="true" className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]" />
          {item}
        </li>
      ))}
    </ul>
  );
}

// ── Plan ────────────────────────────────────────────────────────────

function planLine(summary: BillingSummaryV1, w: ProWords, date: (at: number) => string): string {
  switch (summary.status) {
    case "active":
      return summary.renewsAt ? w.renews(date(summary.renewsAt)) : summary.accessUntil ? w.ends(date(summary.accessUntil)) : "";
    case "grace":
      return summary.graceEndsAt ? w.graceEnds(date(summary.graceEndsAt)) : "";
    case "billing_issue":
      return w.paymentOff;
    case "cancelled_active":
      return summary.accessUntil ? w.ends(date(summary.accessUntil)) : "";
    case "export_only":
      return summary.exportUntil ? w.exportUntil(date(summary.exportUntil)) : w.ended;
    case "expired":
      return w.ended;
    default:
      return "";
  }
}

export type PlanAccountViewProps = ProStoreState & { now: number };

function PlanSection({ s, plan, w, locale }: { s: PlanAccountViewProps; plan: ProState & { summary: BillingSummaryV1 }; w: ProWords; locale: Locale }) {
  const { summary, refundedRenewing, checkout } = plan;
  const date = (at: number) => formatDate(at, locale);
  const { voice, artifacts } = summary.usage;
  const banner = summary.banner;
  const free = summary.status === "free";
  const busy = s.busy !== null;

  const manageWeb = (label = w.manageBilling, tone: "neutral" | "primary" = "neutral") => (
    <Button key="portal" tone={tone} busy={s.busy === "billing:portal"} disabled={busy} onClick={() => void s.openBilling("portal")}>
      {label}
    </Button>
  );
  const manageApple = (label = w.manageApple, tone: "neutral" | "primary" = "neutral") => (
    <Button key="apple" tone={tone} busy={s.busy === "billing:app_store"} disabled={busy} onClick={() => void s.openAppStoreSubscriptions()}>
      {label}
    </Button>
  );
  const updateCard = (
    <Button key="card" tone="primary" busy={s.busy === "billing:update_card"} disabled={busy} onClick={() => void s.openBilling("update_card")}>
      {w.updatePayment}
    </Button>
  );

  // The cloud refuses a second plan while the refunded one would still renew.
  const ended = summary.status === "export_only" || summary.status === "expired" || summary.status === "cancelled_active";
  const canBuy = (free || ended) && !refundedRenewing && !checkout;
  const duplicate = banner?.code === "duplicate_subscription";
  const paymentFailed = summary.status === "grace" || summary.status === "billing_issue";

  const bannerActions = duplicate ? [manageWeb(), manageApple()] : paymentFailed ? [summary.store === "revenuecat_app_store" ? manageApple(w.updatePayment, "primary") : updateCard] : null;
  const bannerWords = banner ? w.banner[banner.code] : undefined;
  const tone: NoticeTone = banner?.severity === "critical" ? "err" : banner?.severity === "warning" ? "warn" : "info";

  return (
    <>
      {refundedRenewing && (
        <Notice id="refunded_renewing" tone="warn" title={w.refundedTitle} actions={refundedRenewing.store === "paddle" ? manageWeb(w.cancelSubscription, "primary") : manageApple(w.cancelSubscription, "primary")}>
          <p>{w.refundedBody(date(refundedRenewing.renewsAt))}</p>
        </Notice>
      )}
      {banner && (
        <Notice
          id={banner.code}
          tone={tone}
          title={bannerWords?.title ?? banner.title}
          aside={banner.deadline && banner.deadline > s.now ? w.daysLeft(daysLeft(banner.deadline, s.now)) : undefined}
          actions={bannerActions}
        >
          <p>{bannerWords ? bannerWords.body(banner.deadline ? date(banner.deadline) : null) : banner.message}</p>
          {banner.offloaded.count > 0 && banner.code !== "export_window_ended" && <p>{w.onlyInCloud(banner.offloaded.count, formatStored(banner.offloaded.bytes))}</p>}
        </Notice>
      )}

      <div className={`${CARD} flex flex-col gap-4 p-4`} data-pro-plan={summary.status}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">{free ? w.freePlan : w.proName}</span>
              {!free && <span className="tc-meta">{w.price}</span>}
              {!free && <StatusChip tone={STATUS_TONE[summary.status]}>{w.status[summary.status]}</StatusChip>}
            </div>
            <span className="tc-meta">
              {free ? w.freeSignedIn : [planLine(summary, w, date), summary.store === "paddle" ? w.throughPaddle : summary.store ? w.throughAppStore : ""].filter(Boolean).join(" · ")}
            </span>
          </div>
          {!free && !paymentFailed && !duplicate && !refundedRenewing && summary.store && (summary.store === "paddle" ? manageWeb() : manageApple())}
        </div>

        {voice.limitMs > 0 && (
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <Meter
              label={w.voice}
              value={w.voiceUsed(Math.min(Math.ceil(voice.usedMs / MINUTE_MS), Math.round(voice.limitMs / MINUTE_MS)), Math.round(voice.limitMs / MINUTE_MS))}
              share={voice.usedMs / voice.limitMs}
              detail={voice.resetsAt ? w.resets(date(voice.resetsAt)) : undefined}
            />
            {artifacts.limitBytes > 0 && (
              <Meter label={w.storage} value={w.storageUsed(formatStored(artifacts.usedBytes), formatStored(artifacts.limitBytes))} share={artifacts.usedBytes / artifacts.limitBytes} />
            )}
          </div>
        )}

        {canBuy && (
          <div className="flex flex-col gap-3">
            {free && <Points items={w.proPoints} />}
            <div className="flex flex-wrap items-center gap-3">
              <Button tone={summary.status === "cancelled_active" ? "neutral" : "primary"} busy={s.busy === "checkout"} disabled={busy} onClick={() => void s.startCheckout()}>
                {free ? w.upgrade : w.resubscribe}
              </Button>
              <span className="tc-meta">{w.upgradeHint}</span>
            </div>
          </div>
        )}
        {checkout && (
          <div role="status" data-pro-checkout className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--divider)] pt-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="tc-body-sm">{w.checkoutOpen}</span>
              <span className="tc-meta">{w.checkoutOpenHint}</span>
            </div>
            <div className="flex gap-2">
              <Button busy={s.busy === "checkout"} disabled={busy} onClick={() => void s.startCheckout()}>
                {w.checkoutReopen}
              </Button>
              <Button tone="quiet" busy={s.busy === "cancel-checkout"} disabled={busy} onClick={() => void s.cancelCheckout()}>
                {w.checkoutCancel}
              </Button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

// ── Payments ────────────────────────────────────────────────────────

const KIND_CLASS: Partial<Record<BillingHistoryItemV1["kind"], string>> = {
  failed_charge: "text-[var(--status-err-ink)]",
  chargeback: "text-[var(--status-err-ink)]",
  refund: "text-[var(--status-warn-ink)]",
};

function HistorySection({ s, w, locale }: { s: PlanAccountViewProps; w: ProWords; locale: Locale }) {
  const items = s.history;
  const cell = "px-4 py-2 text-left font-normal";
  return (
    <Section label={w.history}>
      {s.historyError && (
        <Notice id="history-error" tone="info" actions={<Button onClick={() => void s.loadHistory()}>{w.retry}</Button>}>
          <p>{w.historyFailed}</p>
        </Notice>
      )}
      {items && items.length === 0 && <p className="tc-meta">{w.historyEmpty}</p>}
      {items && items.length > 0 && (
        <div className={`${CARD} overflow-x-auto`}>
          <table className="w-full border-collapse">
            <thead>
              <tr className="tc-meta border-b border-[var(--divider)]">
                <th scope="col" className={cell}>{w.columns.date}</th>
                <th scope="col" className={cell}>{w.columns.what}</th>
                <th scope="col" className={`${cell} !text-right`}>{w.columns.amount}</th>
                <th scope="col" className={`${cell} !text-right`}>{w.columns.receipt}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--divider)]">
              {items.map((item) => {
                const when = formatDate(item.occurredAt, locale);
                return (
                  <tr key={item.id} data-pro-charge={item.kind} className="tc-body-sm">
                    <td className={`${cell} whitespace-nowrap tabular-nums`}>{when}</td>
                    <td className={cell}>
                      <span className={KIND_CLASS[item.kind]}>{w.kind[item.kind]}</span>
                    </td>
                    <td className={`${cell} whitespace-nowrap !text-right tabular-nums`}>
                      {item.amountMinor !== null && item.currency ? formatMoney(item.amountMinor, item.currency, locale) : <span className="tc-meta">{item.receipt ? w.amountUnknown : ""}</span>}
                    </td>
                    <td className="px-4 py-1 text-right">
                      {item.receipt?.type === "paddle_invoice_pdf" && (
                        <Button tone="quiet" busy={s.busy === `receipt:${item.id}`} disabled={s.busy !== null} aria-label={`${w.invoice}, ${when}`} onClick={() => void s.openReceipt(item.id)}>
                          {w.invoice}
                        </Button>
                      )}
                      {item.receipt?.type === "app_store_subscriptions" && (
                        <Button tone="quiet" disabled={s.busy !== null} aria-label={`${w.appleReceipt}, ${when}`} onClick={() => void s.openAppStoreSubscriptions()}>
                          {w.appleReceipt}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {s.historyCursor && (
        <div>
          <Button tone="quiet" onClick={() => void s.loadHistory(true)}>{w.historyMore}</Button>
        </div>
      )}
    </Section>
  );
}

// ── Account and devices ─────────────────────────────────────────────

type Asking =
  | { what: "sign-out" }
  | { what: "unlink"; provider: ProProvider; subjectRef: string }
  | { what: "approve" | "revoke"; device: ProDevice }
  | { what: "delete" | "delete-final"; preview: DeletionPreviewV1 };

function AccountSection({ s, plan, w, locale, ask }: { s: PlanAccountViewProps; plan: ProState; w: ProWords; locale: Locale; ask: (asking: Asking) => void }) {
  const account = plan.account!;
  const trusted = account.enrollment === "trusted_device";
  const missing = PRO_PROVIDERS.filter((provider) => plan.providers[provider] && !account.identities.some((known) => known.provider === provider));
  return (
    <Section
      label={w.account}
      action={
        <Button tone="quiet" busy={s.busy === "sign-out"} disabled={s.busy !== null} onClick={() => ask({ what: "sign-out" })}>
          {w.signOut}
        </Button>
      }
    >
      <div className={CARD}>
        <ul aria-label={w.signedInWith} className="divide-y divide-[var(--divider)]">
          {account.identities.map((identity) => (
            <li key={`${identity.provider}:${identity.subjectRef}`} data-pro-identity={identity.provider} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div className="flex min-w-0 flex-col">
                <span className="tc-body-sm">{PROVIDER_NAME[identity.provider]}</span>
                <span className="tc-meta">{w.linked(formatDate(identity.linkedAt, locale))}</span>
              </div>
              {trusted && account.identities.length > 1 && (
                <Button
                  tone="quiet"
                  busy={s.busy === `unlink:${identity.subjectRef}`}
                  disabled={s.busy !== null}
                  aria-label={`${w.removeSignIn} ${PROVIDER_NAME[identity.provider]}`}
                  onClick={() => ask({ what: "unlink", provider: identity.provider, subjectRef: identity.subjectRef })}
                >
                  {w.removeSignIn}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {trusted && missing.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--divider)] px-4 py-3">
            <span className="tc-meta min-w-0 flex-1 basis-[220px]">{w.addSignInHint}</span>
            <div className="flex flex-wrap gap-2">
              {missing.map((provider) => (
                <Button key={provider} busy={s.busy === `link:${provider}`} disabled={s.busy !== null} onClick={() => void s.linkIdentity(provider)}>
                  {w.addSignIn(PROVIDER_NAME[provider])}
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

function DevicesSection({ s, plan, w, locale, ask }: { s: PlanAccountViewProps; plan: ProState; w: ProWords; locale: Locale; ask: (asking: Asking) => void }) {
  const trusted = plan.account?.enrollment === "trusted_device";
  return (
    <Section label={w.devices} count={plan.devices.length || undefined} hint={w.devicesHint}>
      {!trusted && (
        <Notice id="mac-waiting" tone="warn">
          <p>{w.thisMacWaiting}</p>
        </Notice>
      )}
      {plan.devices.length > 0 && (
        <ul className={`${CARD} divide-y divide-[var(--divider)]`}>
          {plan.devices.map((device) => (
            <li key={device.deviceId} data-pro-device={device.enrollment} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
              <div className="flex min-w-0 flex-col">
                <span className="tc-body-sm truncate">{device.name}</span>
                <span className="tc-meta">{device.current ? w.thisMac : `${w.kinds[device.kind] ?? w.kinds.other} · ${w.lastSeen(formatDate(device.lastSeenAt, locale))}`}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip tone={device.enrollment === "trusted_device" ? "ok" : "warn"}>{device.enrollment === "trusted_device" ? w.trusted : w.waiting}</StatusChip>
                {!device.current && device.enrollment === "untrusted" && trusted && (
                  <Button busy={s.busy === `approve:${device.deviceId}`} disabled={s.busy !== null} aria-label={`${w.approve} ${device.name}`} onClick={() => ask({ what: "approve", device })}>
                    {w.approve}
                  </Button>
                )}
                {!device.current && (
                  <Button tone="quiet" busy={s.busy === `revoke:${device.deviceId}`} disabled={s.busy !== null} aria-label={`${w.revoke} ${device.name}`} onClick={() => ask({ what: "revoke", device })}>
                    {w.revoke}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ── Deleting ────────────────────────────────────────────────────────

/** What goes and what stays, from the cloud's own count. */
function DeletionFacts({ preview, webPlan, w }: { preview: DeletionPreviewV1; webPlan: boolean; w: ProWords }) {
  return (
    <div className="flex flex-col gap-3 whitespace-normal">
      <Points
        items={[
          w.deleteArtifacts(preview.artifacts),
          ...(preview.onlyInCloud > 0 ? [w.deleteOnlyCloud(preview.onlyInCloud, formatStored(preview.onlyInCloudBytes))] : []),
          ...(webPlan ? [w.deletePaddle] : []),
          w.deleteDevices,
        ]}
      />
      {preview.appStoreSubscription && <p className="text-[var(--status-warn-ink)]">{w.deleteApple}</p>}
      <p>{w.deleteStays}</p>
    </div>
  );
}

function DeletionReceipt({ s, receipt, w, locale }: { s: PlanAccountViewProps; receipt: ProDeletionReceipt; w: ProWords; locale: Locale }) {
  const [copied, setCopied] = useState(false);
  const deleted = receipt.state === "deleted";
  return (
    <Notice
      id="deletion-receipt"
      tone="info"
      title={deleted ? w.receiptDeleted : w.receiptDeleting}
      actions={
        <>
          {receipt.appStoreSubscription && (
            <Button tone="primary" disabled={s.busy !== null} onClick={() => void s.openAppStoreSubscriptions()}>
              {w.manageApple}
            </Button>
          )}
          <Button onClick={() => void navigator.clipboard.writeText(receipt.receiptId).then(() => setCopied(true), () => {})}>{copied ? w.receiptCopied : w.receiptCopy}</Button>
          {deleted && (
            <Button tone="quiet" onClick={() => void s.dismissDeletion()}>
              {w.dismiss}
            </Button>
          )}
        </>
      }
    >
      <p>{deleted ? w.receiptDeletedBody(formatDate(receipt.completedAt ?? receipt.requestedAt, locale)) : w.receiptDeletingBody}</p>
      {receipt.appStoreSubscription && <p className="text-[var(--status-warn-ink)]">{w.receiptApple}</p>}
      <p className="tc-meta">
        {w.receiptId}{" "}
        <span className="select-text break-all" style={{ fontFamily: "var(--font-mono)" }}>
          {receipt.receiptId}
        </span>
      </p>
    </Notice>
  );
}

// ── The page ────────────────────────────────────────────────────────

function SignInButtons({ s, plan, w }: { s: PlanAccountViewProps; plan: ProState; w: ProWords }) {
  const offered = PRO_PROVIDERS.filter((provider) => plan.providers[provider]);
  if (offered.length === 0) return <p className="tc-meta">{w.noProviders}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {offered.map((provider) => (
          <Button key={provider} size="md" busy={s.busy === `sign-in:${provider}`} disabled={s.busy !== null} onClick={() => void s.signIn(provider)}>
            {w.signInWith(PROVIDER_NAME[provider])}
          </Button>
        ))}
      </div>
      <p className="tc-meta">{w.signInHint}</p>
    </div>
  );
}

function SignedOut({ s, plan, w }: { s: PlanAccountViewProps; plan: ProState; w: ProWords }) {
  return (
    <>
      <div className={`${CARD} flex flex-col gap-3 p-4`} data-pro-plan="local">
        <span className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">{w.freeTitle}</span>
        <Points items={w.freePoints} />
        <p className="tc-meta">{w.freeNoAccount}</p>
      </div>
      <div className={`${CARD} flex flex-col gap-4 p-4`}>
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <span className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">{w.proName}</span>
            <span className="tc-meta">{w.price}</span>
          </div>
          <Points items={w.proPoints} />
        </div>
        <div className="flex flex-col gap-2 border-t border-[var(--divider)] pt-4">
          <span className="tc-body-sm font-medium">{w.signInTitle}</span>
          <SignInButtons s={s} plan={plan} w={w} />
        </div>
      </div>
    </>
  );
}

/** Errors already told where they happened. */
const isRefresh = (from: ProBusy | null) => from === null;

export function PlanAccountView(s: PlanAccountViewProps) {
  const w = useT().pro;
  const locale = useLocaleStore((state) => state.locale);
  const [asking, setAsking] = useState<Asking | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const plan = s.state;
  const accountId = plan?.account?.accountId;
  useEffect(() => setAsking(null), [accountId]);
  useEffect(() => {
    if (s.confirming && !plan?.signingIn) {
      confirmRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [s.confirming, plan?.signingIn]);

  const problem = s.error && (
    <Notice
      id="error"
      tone={isRefresh(s.errorFrom) ? "info" : "err"}
      actions={
        isRefresh(s.errorFrom) ? (
          <Button busy={s.loading} onClick={() => void s.load()}>{w.retry}</Button>
        ) : (
          <Button tone="quiet" onClick={s.dismissError}>{w.dismiss}</Button>
        )
      }
    >
      <p>{errorText(s.error, w)}</p>
      {isRefresh(s.errorFrom) && plan?.summary && <p className="tc-meta">{w.stale}</p>}
    </Notice>
  );
  if (!plan) return problem || <p role="status" className="tc-meta">{w.loading}</p>;

  const closeAsk = () => setAsking(null);
  const doIt = (run: () => Promise<unknown>) => {
    closeAsk();
    void run();
  };
  const startDelete = async () => {
    const preview = await s.previewDeletion();
    if (preview) setAsking({ what: "delete", preview });
  };
  const confirmWith = plan.account ? PRO_PROVIDERS.filter((provider) => plan.providers[provider] && plan.account!.identities.some((known) => known.provider === provider)) : [];
  const { summary } = plan;

  return (
    <div className="flex flex-col gap-6" data-pro-view={plan.account ? "account" : "signed-out"}>
      {plan.deletion && !plan.account && <DeletionReceipt s={s} receipt={plan.deletion} w={w} locale={locale} />}
      {problem}
      {plan.signingIn && (
        <Notice id="signing-in" tone="info" actions={<Button onClick={() => void s.cancelSignIn()}>{w.cancel}</Button>}>
          <p>{w.waitingBrowser(PROVIDER_NAME[plan.signingIn.provider])}</p>
        </Notice>
      )}
      {s.confirming && !plan.signingIn && (
        <div ref={confirmRef}>
          <Notice
            id="confirm-identity"
            tone="info"
            title={w.confirmTitle}
            actions={
              <>
                {confirmWith.map((provider) => (
                  <Button key={provider} tone={s.confirming === "delete" ? "danger" : "neutral"} disabled={s.busy !== null} onClick={() => void s.confirmIdentity(provider)}>
                    {w.confirmWith(PROVIDER_NAME[provider])}
                  </Button>
                ))}
                <Button tone="quiet" onClick={s.stopConfirming}>{w.cancel}</Button>
              </>
            }
          >
            <p>{s.confirming === "delete" ? w.confirmDelete : w.confirmBody}</p>
          </Notice>
        </div>
      )}

      {!plan.account ? (
        <SignedOut s={s} plan={plan} w={w} />
      ) : (
        <>
          {summary ? <PlanSection s={s} plan={{ ...plan, summary }} w={w} locale={locale} /> : !s.error && <p role="status" className="tc-meta">{w.loading}</p>}
          {(s.historyError || (s.history && (s.history.length > 0 || summary?.status !== "free"))) && <HistorySection s={s} w={w} locale={locale} />}
          <AccountSection s={s} plan={plan} w={w} locale={locale} ask={setAsking} />
          <DevicesSection s={s} plan={plan} w={w} locale={locale} ask={setAsking} />
          <Section label={w.delete} hint={w.deleteHint}>
            <div>
              <Button tone="danger" busy={s.busy === "preview-deletion" || s.busy === "delete"} disabled={s.busy !== null} onClick={() => void startDelete()}>
                {s.busy === "delete" ? w.deleting : w.deleteAction}
              </Button>
            </div>
          </Section>
        </>
      )}

      <ConfirmDialog open={asking?.what === "sign-out"} title={w.signOutTitle} body={w.signOutBody} confirmLabel={w.signOut} onCancel={closeAsk} onConfirm={() => doIt(s.signOut)} />
      {asking?.what === "unlink" && (
        <ConfirmDialog
          open
          title={w.removeSignInTitle(PROVIDER_NAME[asking.provider])}
          body={w.removeSignInBody(PROVIDER_NAME[asking.provider])}
          confirmLabel={w.removeSignIn}
          confirmTone="danger"
          focusCancel
          onCancel={closeAsk}
          onConfirm={() => doIt(() => s.unlinkIdentity(asking.provider, asking.subjectRef))}
        />
      )}
      {asking?.what === "approve" && (
        <ConfirmDialog open title={w.approveTitle(asking.device.name)} body={w.approveBody} confirmLabel={w.approve} focusCancel onCancel={closeAsk} onConfirm={() => doIt(() => s.approveDevice(asking.device.deviceId))} />
      )}
      {asking?.what === "revoke" && (
        <ConfirmDialog
          open
          title={w.revokeTitle(asking.device.name)}
          body={w.revokeBody}
          confirmLabel={w.revoke}
          confirmTone="danger"
          focusCancel
          onCancel={closeAsk}
          onConfirm={() => doIt(() => s.revokeDevice(asking.device.deviceId))}
        />
      )}
      {asking?.what === "delete" && (
        <ConfirmDialog
          key="delete"
          open
          title={w.deleteTitle}
          body={<DeletionFacts preview={asking.preview} webPlan={summary?.store === "paddle" && summary.status !== "expired"} w={w} />}
          confirmLabel={w.deleteNext}
          focusCancel
          onCancel={closeAsk}
          onConfirm={() => setAsking({ what: "delete-final", preview: asking.preview })}
        />
      )}
      {asking?.what === "delete-final" && (
        <ConfirmDialog
          key="delete-final"
          open
          title={w.deleteFinalTitle}
          body={asking.preview.onlyInCloud > 0 ? w.deleteFinalLoses(asking.preview.onlyInCloud) : w.deleteFinalBody}
          confirmLabel={w.deleteFinal}
          confirmTone="danger"
          focusCancel
          onCancel={closeAsk}
          onConfirm={() => doIt(() => s.deleteAccount(asking.preview.onlyInCloud))}
        />
      )}
    </div>
  );
}

export function PlanAccountSettings() {
  const store = useProStore();
  const { load, refresh, loadHistory } = store;
  const accountId = store.state?.account?.accountId;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const unwatch = watchPro();
    void load();
    // Coming back from the browser is when a plan or a card has just changed.
    const onFocus = () => {
      setNow(Date.now());
      void refresh();
    };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => {
      unwatch();
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [load, refresh]);
  useEffect(() => {
    if (accountId) void loadHistory();
  }, [accountId, loadHistory]);

  return <PlanAccountView {...store} now={now} />;
}
