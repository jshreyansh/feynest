import { useEffect, useRef, useState, type ReactNode } from "react";
import { AudioLines, CircleAlert, Cloud, HardDrive, Inbox, Info, Laptop, LayoutGrid, Link2, MonitorSmartphone, Plus, Server, Smartphone, Trash2, TriangleAlert, type LucideIcon } from "lucide-react";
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
import { ProviderMark } from "./settings/ProviderMark";
import { Block, Gauge, Item, List, MarkTile } from "./settings/settingsKit";
import { Button, StatusChip, type ChipTone } from "./ui/parts";
import { ConfirmDialog } from "./ui/ConfirmDialog";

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
const NOTICE: Record<NoticeTone, { box: string; ink: string; icon: LucideIcon }> = {
  info: { box: "", ink: "text-[var(--text-primary)]", icon: Info },
  warn: { box: "!bg-[var(--status-warn-soft)]", ink: "text-[var(--status-warn-ink)]", icon: TriangleAlert },
  err: { box: "!bg-[var(--status-err-soft)]", ink: "text-[var(--status-err-ink)]", icon: CircleAlert },
};

function Notice({ tone, title, aside, actions, children, id }: { tone: NoticeTone; title?: string; aside?: string; actions?: ReactNode; children?: ReactNode; id: string }) {
  const { box, ink, icon: Icon } = NOTICE[tone];
  return (
    <div role={tone === "info" ? "status" : "alert"} data-pro-notice={id} data-tone={tone} className={`st-note ${box}`.trim()}>
      <Icon size={14} strokeWidth={1.75} className="st-note-icon" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title && (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className={`text-[length:var(--text-base)] font-medium ${ink}`}>{title}</span>
            {aside && <span className={`font-medium tabular-nums ${ink}`}>{aside}</span>}
          </div>
        )}
        {children && <div className="flex max-w-[84ch] flex-col gap-1 text-pretty">{children}</div>}
        {actions && <div className="flex flex-wrap gap-2 pt-1.5">{actions}</div>}
      </div>
    </div>
  );
}

/** How much of one allowance is used. */
function Meter({ label, value, detail, share, settingId }: { label: string; value: string; detail?: string; share: number; settingId: string }) {
  const percent = share * 100;
  return (
    <div data-setting-id={settingId} className="flex min-w-0 flex-col gap-2 px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="tc-meta">{label}</span>
        {detail && <span className="tc-meta">{detail}</span>}
      </div>
      <span className="st-meter-value">{value}</span>
      <Gauge value={percent} tone={percent >= 100 ? "err" : percent >= 85 ? "warn" : "neutral"} label={label} />
    </div>
  );
}

/** What a plan includes, each with a picture of the thing itself. */
function Points({ items, icons }: { items: string[]; icons: readonly LucideIcon[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item, i) => {
        const Icon = icons[i] ?? Info;
        return (
          <li key={item} className="tc-body-sm flex gap-2.5">
            <Icon size={15} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--text-metadata)]" />
            <span className="text-pretty">{item}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** The picture of Pro, with the way in beside it. The artwork follows the theme (settings.css). */
function Hero({ settingId, status, now, w, children }: { settingId: string; status?: string; now: string; w: ProWords; children?: ReactNode }) {
  return (
    <div className="st-list pro-hero" data-setting-id={settingId} data-pro-plan={status}>
      <div className="pro-hero-art" aria-hidden="true" />
      <div className="pro-hero-words">
        <span className="pro-hero-eyebrow"><span className="pro-hero-now">{now}</span>{w.proName}<span className="pro-hero-price">{w.price}</span></span>
        <h4 className="pro-hero-title">{w.heroTitle}</h4>
        <p className="pro-hero-body">{w.heroBody}</p>
        <div className="pro-hero-act">{children}</div>
      </div>
    </div>
  );
}

/** What Pro adds, one picture each. */
const PRO_ART = ["share", "voice", "inbox"] as const;
function ProCards({ w, settingIds }: { w: ProWords; settingIds?: readonly (string | undefined)[] }) {
  return (
    <div className="flex flex-col gap-3">
      <ChiefCard w={w} settingId={settingIds?.[1]} />
      <ul className="st-grid st-grid-2">
        {w.proPoints.map((point, i) =>
          PRO_ART[i] === "voice" ? null : (
            <li key={point} className="st-list pro-card" data-setting-id={settingIds?.[i]}>
              <div className="pro-card-art" data-art={PRO_ART[i]} aria-hidden="true" />
              <div className="flex flex-col gap-1 px-3.5 pb-4 pt-3">
                <span className="st-card-title">{w.proCards[i]}</span>
                <span className="tc-meta text-pretty">{point}</span>
              </div>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}

const CHIEF_LOOKS = ["minimal", "editorial", "orb"] as const;

/** Your Chief of Staff: who it can be, and a moment of talking to it. The conversation is an example. */
function ChiefCard({ w, settingId }: { w: ProWords; settingId?: string }) {
  return (
    <section className="st-list pro-chief" data-setting-id={settingId}>
      <div className="pro-chief-words">
        <h4 className="pro-chief-title">{w.chief.title}</h4>
        <p className="tc-body-sm text-pretty text-[var(--text-secondary)]">{w.chief.body}</p>
        <ul className="pro-looks">
          {CHIEF_LOOKS.map((look, i) => (
            <li key={look}>
              <span className="pro-look" data-look={look} aria-hidden="true" />
              {w.chief.looks[i]}
            </li>
          ))}
          <li>
            <span className="pro-look" data-look="more" aria-hidden="true"><Plus size={16} strokeWidth={1.75} /></span>
            {w.chief.more}
          </li>
        </ul>
        <p className="tc-meta text-pretty">{w.proPoints[1]}</p>
      </div>
      <div className="pro-chief-scene" aria-hidden="true">
        <div className="pro-talk">
          <div className="pro-talk-who">
            <span className="pro-look" data-look="minimal" />
            <span className="pro-talk-name">{w.chief.name}</span>
          </div>
          {w.chief.talk.map((line, i) => (
            <p key={line} className="pro-talk-line" data-from={i % 2 ? "chief" : "you"}>{line}</p>
          ))}
        </div>
      </div>
    </section>
  );
}
const FREE_ICONS = [LayoutGrid, Smartphone, Cloud, Server] as const;
const PRO_ICONS = [Link2, HardDrive, AudioLines, Inbox] as const;

/** The two plans side by side, last on the page: what's free, and what Pro adds to it. */
function PlanCards({ w, signedIn, getPro }: { w: ProWords; signedIn: boolean; getPro?: ReactNode }) {
  return (
    <Block title={w.plans.title}>
      <div className="st-grid st-grid-2">
        <section className="st-list pro-offer" data-pro-plan="local" aria-label={w.plans.free}>
          <div className="pro-offer-head">
            <span className="pro-offer-name">{w.plans.free}{signedIn && <StatusChip tone="neutral">{w.plans.current}</StatusChip>}</span>
            <span className="pro-offer-price">{w.plans.freePrice}</span>
            <p className="tc-meta text-pretty">{w.plans.freeLead}</p>
          </div>
          <Points items={w.freePoints} icons={FREE_ICONS} />
          {!signedIn && <p className="pro-offer-foot tc-meta text-pretty">{w.freeNoAccount}</p>}
        </section>
        <section className="st-list pro-offer" data-offer="pro" aria-label={w.proName}>
          <div className="pro-offer-head">
            <span className="pro-offer-name">{w.proName}</span>
            <span className="pro-offer-price">{w.price}</span>
            <p className="tc-meta text-pretty">{w.plans.proLead}</p>
          </div>
          <Points items={w.plans.proPoints} icons={PRO_ICONS} />
          {getPro && <div className="pro-offer-foot">{getPro}</div>}
        </section>
      </div>
    </Block>
  );
}
const PRO_IDS = ["pro-storage", "pro-voice"] as const;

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

  const buy = (
    <div className="flex flex-wrap items-center gap-3">
      <Button size={free ? "md" : undefined} tone={summary.status === "cancelled_active" ? "neutral" : "primary"} busy={s.busy === "checkout"} disabled={busy} onClick={() => void s.startCheckout()}>
        {free ? w.upgrade : w.resubscribe}
      </Button>
      <span className="tc-meta">{w.upgradeHint}</span>
    </div>
  );
  const checkoutRow = checkout && (
    <div role="status" data-pro-checkout className={`flex flex-wrap items-center justify-between gap-3 ${free ? "" : "px-4 py-3"}`}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="tc-body-sm font-medium">{w.checkoutOpen}</span>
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
  );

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

      {free ? (
        <>
          <Hero settingId="pro-plan" status={summary.status} now={w.freePlan} w={w}>
            {canBuy && buy}
            {checkoutRow}
          </Hero>
          <p className="tc-body-sm -mb-3 text-[var(--text-secondary)]">{w.freeSignedIn}</p>
          <ProCards w={w} settingIds={voice.limitMs > 0 ? undefined : PRO_IDS} />
          <PlanCards
            w={w}
            signedIn
            getPro={canBuy && <Button size="md" tone="primary" busy={s.busy === "checkout"} disabled={busy} onClick={() => void s.startCheckout()}>{w.railGet}</Button>}
          />
        </>
      ) : (
        <div className="st-list pro-plan" data-setting-id="pro-plan" data-pro-plan={summary.status}>
          <div className="pro-hero-art" aria-hidden="true" />
          <div className="pro-plan-head">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="st-plan-name">{w.proName}</span>
                <span className="tc-meta">{w.price}</span>
                <StatusChip tone={STATUS_TONE[summary.status]}>{w.status[summary.status]}</StatusChip>
              </div>
              <span className="tc-meta">
                {[planLine(summary, w, date), summary.store === "paddle" ? w.throughPaddle : summary.store ? w.throughAppStore : ""].filter(Boolean).join(" · ")}
              </span>
            </div>
            {!paymentFailed && !duplicate && !refundedRenewing && summary.store && (summary.store === "paddle" ? manageWeb() : manageApple())}
          </div>

          {voice.limitMs > 0 && (
            <div className="st-stats">
              <Meter
                settingId="pro-voice"
                label={w.voice}
                value={w.voiceUsed(Math.min(Math.ceil(voice.usedMs / MINUTE_MS), Math.round(voice.limitMs / MINUTE_MS)), Math.round(voice.limitMs / MINUTE_MS))}
                share={voice.usedMs / voice.limitMs}
                detail={voice.resetsAt ? w.resets(date(voice.resetsAt)) : undefined}
              />
              {artifacts.limitBytes > 0 && (
                <Meter settingId="pro-storage" label={w.storage} value={w.storageUsed(formatStored(artifacts.usedBytes), formatStored(artifacts.limitBytes))} share={artifacts.usedBytes / artifacts.limitBytes} />
              )}
            </div>
          )}

          {canBuy && <div className="px-4 py-3">{buy}</div>}
          {checkoutRow}
        </div>
      )}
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
  const cell = "px-3.5 py-2 text-left font-normal";
  return (
    <Block title={w.history} settingId="pro-invoices">
      {s.historyError && (
        <Notice id="history-error" tone="info" actions={<Button onClick={() => void s.loadHistory()}>{w.retry}</Button>}>
          <p>{w.historyFailed}</p>
        </Notice>
      )}
      {items && items.length === 0 && <p className="tc-meta">{w.historyEmpty}</p>}
      {items && items.length > 0 && (
        <div className="st-list overflow-x-auto">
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
                    <td className="px-3.5 py-1 text-right">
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
    </Block>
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
    <Block
      title={w.account}
      settingId="pro-linked-signins"
      action={
        <Button size="sm" tone="quiet" busy={s.busy === "sign-out"} disabled={s.busy !== null} onClick={() => ask({ what: "sign-out" })}>
          {w.signOut}
        </Button>
      }
    >
      <List label={w.signedInWith}>
        {account.identities.map((identity) => (
          <Item
            key={`${identity.provider}:${identity.subjectRef}`}
            data-pro-identity={identity.provider}
            tile={<MarkTile name=""><ProviderMark provider={identity.provider} /></MarkTile>}
            title={PROVIDER_NAME[identity.provider]}
            meta={w.linked(formatDate(identity.linkedAt, locale))}
            actions={
              trusted && account.identities.length > 1 && (
                <Button
                  size="sm"
                  tone="quiet"
                  busy={s.busy === `unlink:${identity.subjectRef}`}
                  disabled={s.busy !== null}
                  aria-label={`${w.removeSignIn} ${PROVIDER_NAME[identity.provider]}`}
                  onClick={() => ask({ what: "unlink", provider: identity.provider, subjectRef: identity.subjectRef })}
                >
                  {w.removeSignIn}
                </Button>
              )
            }
          />
        ))}
        {trusted && missing.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="tc-meta min-w-0 flex-1 basis-[220px]">{w.addSignInHint}</span>
            <div className="flex flex-wrap gap-2">
              {missing.map((provider) => (
                <Button key={provider} size="sm" leading={<ProviderMark provider={provider} size={13} />} busy={s.busy === `link:${provider}`} disabled={s.busy !== null} onClick={() => void s.linkIdentity(provider)}>
                  {w.addSignIn(PROVIDER_NAME[provider])}
                </Button>
              ))}
            </div>
          </div>
        )}
      </List>
    </Block>
  );
}

const DEVICE_ICON: Record<string, LucideIcon> = { mac: Laptop, phone: Smartphone, host: Server };

function DevicesSection({ s, plan, w, locale, ask }: { s: PlanAccountViewProps; plan: ProState; w: ProWords; locale: Locale; ask: (asking: Asking) => void }) {
  const trusted = plan.account?.enrollment === "trusted_device";
  return (
    <Block title={w.devices} count={plan.devices.length} hint={w.devicesHint} settingId="pro-trusted-devices">
      {!trusted && (
        <Notice id="mac-waiting" tone="warn">
          <p>{w.thisMacWaiting}</p>
        </Notice>
      )}
      {plan.devices.length > 0 && (
        <List>
          {plan.devices.map((device) => (
            <Item
              key={device.deviceId}
              data-pro-device={device.enrollment}
              icon={DEVICE_ICON[device.kind] ?? MonitorSmartphone}
              title={device.name}
              chips={<StatusChip tone={device.enrollment === "trusted_device" ? "ok" : "warn"}>{device.enrollment === "trusted_device" ? w.trusted : w.waiting}</StatusChip>}
              meta={device.current ? w.thisMac : `${w.kinds[device.kind] ?? w.kinds.other} · ${w.lastSeen(formatDate(device.lastSeenAt, locale))}`}
              actions={
                !device.current && (
                  <>
                    {device.enrollment === "untrusted" && trusted && (
                      <Button size="sm" busy={s.busy === `approve:${device.deviceId}`} disabled={s.busy !== null} aria-label={`${w.approve} ${device.name}`} onClick={() => ask({ what: "approve", device })}>
                        {w.approve}
                      </Button>
                    )}
                    <Button size="sm" tone="quiet" busy={s.busy === `revoke:${device.deviceId}`} disabled={s.busy !== null} aria-label={`${w.revoke} ${device.name}`} onClick={() => ask({ what: "revoke", device })}>
                      {w.revoke}
                    </Button>
                  </>
                )
              }
            />
          ))}
        </List>
      )}
    </Block>
  );
}

// ── Deleting ────────────────────────────────────────────────────────

/** What goes and what stays, from the cloud's own count. */
function DeletionFacts({ preview, webPlan, w }: { preview: DeletionPreviewV1; webPlan: boolean; w: ProWords }) {
  return (
    <div className="flex flex-col gap-3 whitespace-normal">
      <ul className="flex list-disc flex-col gap-1 pl-4">
        {[
          w.deleteArtifacts(preview.artifacts),
          ...(preview.onlyInCloud > 0 ? [w.deleteOnlyCloud(preview.onlyInCloud, formatStored(preview.onlyInCloudBytes))] : []),
          ...(webPlan ? [w.deletePaddle] : []),
          w.deleteDevices,
        ].map((line) => <li key={line}>{line}</li>)}
      </ul>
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
          <Button key={provider} leading={<ProviderMark provider={provider} />} size="md" busy={s.busy === `sign-in:${provider}`} disabled={s.busy !== null} onClick={() => void s.signIn(provider)}>
            {w.signInWith(PROVIDER_NAME[provider])}
          </Button>
        ))}
      </div>
      <p className="tc-meta">{w.signInHint}</p>
    </div>
  );
}

function SignedOut({ s, plan, w }: { s: PlanAccountViewProps; plan: ProState; w: ProWords }) {
  const signIns = useRef<HTMLDivElement>(null);
  const offered = PRO_PROVIDERS.filter((provider) => plan.providers[provider]);
  // Pro starts with signing in. With several ways to do that, the choice is at the top of the page.
  const getPro = () => {
    if (offered.length === 1) return void s.signIn(offered[0]);
    signIns.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    signIns.current?.querySelector("button")?.focus({ preventScroll: true });
  };
  return (
    <>
      <Hero settingId="pro-plan" now={w.freeTitle} w={w}>
        <div ref={signIns} data-setting-id="pro-linked-signins" role="group" aria-label={w.signInTitle}>
          <SignInButtons s={s} plan={plan} w={w} />
        </div>
      </Hero>
      <ProCards w={w} settingIds={PRO_IDS} />
      <PlanCards w={w} signedIn={false} getPro={offered.length > 0 && <Button size="md" tone="primary" disabled={s.busy !== null} onClick={getPro}>{w.railGet}</Button>} />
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
    <div className="flex flex-col gap-7" data-pro-view={plan.account ? "account" : "signed-out"}>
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
          <List>
            <Item
              icon={Trash2}
              title={w.delete}
              meta={w.deleteHint}
              actions={
                <Button size="sm" tone="danger" busy={s.busy === "preview-deletion" || s.busy === "delete"} disabled={s.busy !== null} onClick={() => void startDelete()}>
                  {s.busy === "delete" ? w.deleting : w.deleteAction}
                </Button>
              }
            />
          </List>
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
