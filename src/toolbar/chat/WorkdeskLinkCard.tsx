import { useState } from "react";
import { ArrowRight, FileText } from "lucide-react";
import type { WorkdeskMessageArtifactRef, WorkdeskMessageCard, WorkdeskMessageStatus } from "../../../shared/workdesk-links";
import { openFileInView } from "../../actions/openSession";
import { Button, StatusChip, type ChipTone } from "../../components/ui/parts";
import { useNotificationStore } from "../../stores/notificationStore";
import { useT } from "../../i18n/useT";
import { useWorkdeskLinksStore, useWorkdeskMessages } from "../../stores/workdeskLinksStore";
import { useNow } from "../../tasks/useNow";

type AsleepAction = "wake" | "hold";

const TONE: Record<WorkdeskMessageStatus, { tone: ChipTone; live?: boolean }> = {
  sent: { tone: "neutral" },
  asleep: { tone: "warn" },
  held: { tone: "neutral" },
  waking: { tone: "info", live: true },
  working: { tone: "info", live: true },
  replied: { tone: "ok" },
  failed: { tone: "err" },
};

function StatusBadge({ status }: { status: WorkdeskMessageStatus }) {
  const t = useT();
  const { tone, live } = TONE[status];
  return (
    <StatusChip tone={tone} dot={live ? false : undefined}>
      {live && <span className="tc-chip-dot tc-live-pip" aria-hidden="true" />}
      {t.linked.status[status]}
    </StatusChip>
  );
}

/** The other workdesk's name gives way first: the one the card is shown in stays readable. Both say themselves in full on hover. */
function WorkdeskName({ label, here }: { label: string; here: boolean }) {
  return (
    <span title={label} className={here ? "max-w-[65%] shrink-0 truncate" : "min-w-0 truncate"}>
      {label}
    </span>
  );
}

/** Why it failed, and what to do when the workdesk couldn't be woken: only a Manager can answer. */
function failureWords(error: string | null | undefined, t: ReturnType<typeof useT>): string {
  const why = error || t.linked.notDelivered;
  return /could\s?n[o']t (?:be )?w[ao]ke|no manager/i.test(why) && !/start a manager/i.test(why) ? `${why} ${t.linked.startManager}` : why;
}

/** The time today, the day before that. */
function sentAt(at: number, now: number): string {
  const date = new Date(at);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

const LONG_REPLY = 280;

function Reply({ text }: { text: string }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const long = text.length > LONG_REPLY || text.split("\n").length > 4;
  return (
    <div className="text-[12.5px] leading-relaxed text-[var(--text-primary)]">
      <p className={`whitespace-pre-wrap break-words ${long && !all ? "line-clamp-4" : ""}`}>{text}</p>
      {long && (
        <button type="button" aria-expanded={all} className="mt-0.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => setAll(!all)}>
          {all ? t.linked.less : t.linked.more}
        </button>
      )}
    </div>
  );
}

/** `local`: the files are on this Mac, so one with a path opens. */
function ArtifactChips({ items, local }: { items: readonly WorkdeskMessageArtifactRef[]; local: boolean }) {
  const t = useT();
  const chip = "inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-[var(--fill-selected)] px-2.5 text-[12px] text-[var(--text-primary)]";
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item, i) => {
        const { path } = item;
        const body = (
          <>
            <FileText size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
            <span className="truncate">{item.title}</span>
          </>
        );
        const key = item.id ?? path ?? `${item.title}:${i}`;
        return local && path ? (
          <button key={key} type="button" title={t.linked.open(item.title)} className={`${chip} hover:bg-[var(--fill-pressed)]`} onClick={() => openFileInView(path)}>
            {body}
          </button>
        ) : (
          <span key={key} title={item.title} className={chip}>
            {body}
          </span>
        );
      })}
    </div>
  );
}

/**
 * One message between two workdesks' Managers. It stays one card, updating in
 * place from sent to its reply.
 */
export function WorkdeskLinkCard({
  card,
  workdeskId,
  onResolveAsleep,
}: {
  card: WorkdeskMessageCard;
  /** The workdesk this is shown in: the chat's own. The active one when it isn't given. */
  workdeskId?: string;
  onResolveAsleep?: (messageId: string, action: AsleepAction) => void | Promise<unknown>;
}) {
  const now = useNow();
  const t = useT();
  const activeId = useWorkdeskLinksStore((s) => s.activeWorkdeskId);
  const hereId = workdeskId ?? activeId;
  const isHere = (at: WorkdeskMessageCard["from"]) => at.hostId === "self" && at.workdeskId === hereId;
  const [resolving, setResolving] = useState<AsleepAction | null>(null);
  const resolve = async (action: AsleepAction) => {
    if (!onResolveAsleep || resolving) return;
    setResolving(action);
    try {
      await onResolveAsleep(card.id, action);
    } finally {
      setResolving(null);
    }
  };
  return (
    <article
      aria-label={t.linked.message(card.fromLabel, card.toLabel)}
      className="flex flex-col gap-2 rounded-[var(--radius-card)] bg-[var(--surface-inset)] px-3 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
          <WorkdeskName label={card.fromLabel} here={isHere(card.from)} />
          <ArrowRight size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
          <WorkdeskName label={card.toLabel} here={isHere(card.to)} />
        </span>
        <time dateTime={new Date(card.createdAt).toISOString()} className="shrink-0 text-[11px] tabular-nums text-[var(--text-muted)]">
          {sentAt(card.createdAt, now)}
        </time>
        <span className="inline-flex shrink-0">
          <StatusBadge status={card.status} />
        </span>
      </div>
      <p title={card.body} className="line-clamp-2 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
        {card.body}
      </p>
      {!!card.attachments?.length && <ArtifactChips items={card.attachments} local={card.from.hostId === "self"} />}
      {card.status === "asleep" && onResolveAsleep && (
        <div className="flex gap-1.5">
          <Button busy={resolving === "wake"} disabled={resolving !== null} title={t.linked.wakeHint(card.toLabel)} onClick={() => void resolve("wake")}>
            {t.linked.wake}
          </Button>
          <Button tone="quiet" busy={resolving === "hold"} disabled={resolving !== null} title={t.linked.holdHint(card.toLabel)} onClick={() => void resolve("hold")}>
            {t.linked.hold}
          </Button>
        </div>
      )}
      {card.status === "replied" && (card.reply || !!card.replyArtifacts?.length) && (
        <div className="flex flex-col gap-2 border-t border-[var(--divider)] pt-2">
          {card.reply && <Reply text={card.reply} />}
          {!!card.replyArtifacts?.length && <ArtifactChips items={card.replyArtifacts} local={card.to.hostId === "self"} />}
        </div>
      )}
      {card.status === "failed" && (
        <p className="break-words text-[12px] leading-snug text-[var(--status-err-ink)]">{failureWords(card.error, t)}</p>
      )}
    </article>
  );
}

/** How long a finished message stays in the list. */
const RECENT_MS = 60 * 60_000;
const finished = (card: WorkdeskMessageCard) => card.status === "replied" || card.status === "failed";
const NONE_HIDDEN: Readonly<Record<string, number>> = {};

/**
 * One workdesk's exchanges with linked ones: under way, asleep, or finished a
 * short while ago. The workdesk is the chat's own, never the one on screen.
 */
export function useLinkedWorkdeskActivity(workdeskId: string | null) {
  const t = useT();
  const messages = useWorkdeskMessages(workdeskId);
  const hidden = useWorkdeskLinksStore((s) => (workdeskId ? s.hiddenByWorkdesk[workdeskId] : undefined) ?? NONE_HIDDEN);
  const now = useNow();

  const items = messages.filter((c) => hidden[c.id] !== c.updatedAt && (!finished(c) || now - c.updatedAt < RECENT_MS)).sort((a, b) => a.createdAt - b.createdAt);

  const dismiss = () => {
    if (workdeskId) useWorkdeskLinksStore.getState().hideMessages(workdeskId, items);
  };

  const resolve = async (messageId: string, action: AsleepAction) => {
    const store = useWorkdeskLinksStore.getState();
    if (await store.resolveAsleep(messageId, action)) return;
    useNotificationStore.getState().notify("warn", failureWords(useWorkdeskLinksStore.getState().error ?? t.linked.notUpdated, t));
  };

  return { items, asleep: items.filter((c) => c.status === "asleep").length, dismiss, resolve };
}
