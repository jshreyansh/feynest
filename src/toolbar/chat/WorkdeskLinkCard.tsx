import { useState } from "react";
import { ArrowRight, ChevronDown, FileText, X } from "lucide-react";
import type { WorkdeskMessageArtifactRef, WorkdeskMessageCard, WorkdeskMessageStatus } from "../../../shared/workdesk-links";
import { openFileInView } from "../../actions/openSession";
import { Button, StatusChip, type ChipTone } from "../../components/ui/parts";
import { useNotificationStore } from "../../stores/notificationStore";
import { useActiveWorkdeskLinks, useWorkdeskLinksStore } from "../../stores/workdeskLinksStore";
import { useNow } from "../../tasks/useNow";

type AsleepAction = "wake" | "hold";

const STATUS: Record<WorkdeskMessageStatus, { label: string; tone: ChipTone; live?: boolean }> = {
  sent: { label: "Sent", tone: "neutral" },
  asleep: { label: "Asleep", tone: "warn" },
  held: { label: "Held until awake", tone: "neutral" },
  waking: { label: "Waking...", tone: "info", live: true },
  working: { label: "Working...", tone: "info", live: true },
  replied: { label: "Replied", tone: "ok" },
  failed: { label: "Failed", tone: "err" },
};

function StatusBadge({ status }: { status: WorkdeskMessageStatus }) {
  const { label, tone, live } = STATUS[status];
  return (
    <StatusChip tone={tone} dot={live ? false : undefined}>
      {live && <span className="tc-chip-dot tc-live-pip" aria-hidden="true" />}
      {label}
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
function failureWords(error: string | null | undefined): string {
  const why = error || "It couldn't be delivered.";
  return /could\s?n[o']t (?:be )?w[ao]ke|no manager/i.test(why) && !/start a manager/i.test(why) ? `${why} Open that workdesk and start a Manager first.` : why;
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
  const [all, setAll] = useState(false);
  const long = text.length > LONG_REPLY || text.split("\n").length > 4;
  return (
    <div className="text-[12.5px] leading-relaxed text-[var(--text-primary)]">
      <p className={`whitespace-pre-wrap break-words ${long && !all ? "line-clamp-4" : ""}`}>{text}</p>
      {long && (
        <button type="button" aria-expanded={all} className="mt-0.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** `local`: the files are on this Mac, so one with a path opens. */
function ArtifactChips({ items, local }: { items: readonly WorkdeskMessageArtifactRef[]; local: boolean }) {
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
          <button key={key} type="button" title={`Open ${item.title}`} className={`${chip} hover:bg-[var(--fill-pressed)]`} onClick={() => openFileInView(path)}>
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
  onResolveAsleep,
}: {
  card: WorkdeskMessageCard;
  onResolveAsleep?: (messageId: string, action: AsleepAction) => void | Promise<unknown>;
}) {
  const now = useNow();
  const activeId = useWorkdeskLinksStore((s) => s.activeWorkdeskId);
  const isHere = (at: WorkdeskMessageCard["from"]) => at.hostId === "self" && at.workdeskId === activeId;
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
      aria-label={`Message from ${card.fromLabel} to ${card.toLabel}`}
      className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-card)] px-3 py-2.5"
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
        <span role="status" className="inline-flex shrink-0">
          <StatusBadge status={card.status} />
        </span>
      </div>
      <p title={card.body} className="line-clamp-2 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
        {card.body}
      </p>
      {!!card.attachments?.length && <ArtifactChips items={card.attachments} local={card.from.hostId === "self"} />}
      {card.status === "asleep" && onResolveAsleep && (
        <div className="flex gap-1.5">
          <Button busy={resolving === "wake"} disabled={resolving !== null} title={`Wake ${card.toLabel} and deliver this now`} onClick={() => void resolve("wake")}>
            Wake
          </Button>
          <Button tone="quiet" busy={resolving === "hold"} disabled={resolving !== null} title={`Deliver this when ${card.toLabel} is next awake`} onClick={() => void resolve("hold")}>
            Hold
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
        <p className="break-words text-[12px] leading-snug text-[var(--status-err-ink)]">{failureWords(card.error)}</p>
      )}
    </article>
  );
}

/** How long a finished message stays in the strip. */
const RECENT_MS = 60 * 60_000;
const finished = (card: WorkdeskMessageCard) => card.status === "replied" || card.status === "failed";

/** Put away until they change, by id and when they'd last changed. Outlives the strip, not the app. */
let putAway: Record<string, number> = {};

/** Shared hook for linked workdesk exchanges (under way, asleep, or recently finished). */
export function useLinkedWorkdeskActivity(enabled = true) {
  const workdeskId = useActiveWorkdeskLinks();
  const loadedFor = useWorkdeskLinksStore((s) => s.activeWorkdeskId);
  const messages = useWorkdeskLinksStore((s) => s.messages);
  const resolveAsleep = useWorkdeskLinksStore((s) => s.resolveAsleep);
  const now = useNow();
  const [dismissed, setDismissed] = useState(putAway);

  const items = enabled
    ? (loadedFor === workdeskId ? messages : [])
        .filter((c) => dismissed[c.id] !== c.updatedAt && (!finished(c) || now - c.updatedAt < RECENT_MS))
        .sort((a, b) => a.createdAt - b.createdAt)
    : [];

  const asleep = items.filter((c) => c.status === "asleep").length;
  const underWay = items.filter((c) => !finished(c)).length;

  const dismiss = () => {
    putAway = { ...putAway, ...Object.fromEntries(items.map((c) => [c.id, c.updatedAt])) };
    setDismissed(putAway);
  };

  const resolve = async (messageId: string, action: AsleepAction) => {
    if (await resolveAsleep(messageId, action)) return;
    useNotificationStore.getState().notify("warn", failureWords(useWorkdeskLinksStore.getState().error ?? "That message couldn't be updated."));
  };

  return { items, asleep, underWay, dismiss, resolve };
}

/** This workdesk's messages to and from linked ones: those under way, and those just finished. Nothing when there are none. */
export function WorkdeskLinkActivityStrip({ className = "" }: { className?: string }) {
  const { items: shown, asleep, underWay, dismiss, resolve } = useLinkedWorkdeskActivity(true);
  const [open, setOpen] = useState(true);
  if (shown.length === 0) return null;

  const summary = asleep > 0 ? `${asleep} asleep` : underWay > 0 ? `${underWay} under way` : `${shown.length} finished`;
  return (
    <section aria-label="Linked workdesk messages" className={`flex min-w-0 flex-col gap-1.5 ${className}`.trim()}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius-ctrl)] px-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
        >
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
          <span className="font-medium">Linked workdesks</span>
          <span className="truncate text-[var(--text-muted)]">{summary}</span>
        </button>
        <button
          type="button"
          aria-label="Hide these messages until they change"
          title="Hide until they change"
          onClick={dismiss}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-ctrl)] text-[var(--text-muted)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
        >
          <X size={12} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="flex max-h-[320px] flex-col gap-1.5 overflow-y-auto">
          {shown.map((card) => (
            <WorkdeskLinkCard key={card.id} card={card} onResolveAsleep={resolve} />
          ))}
        </div>
      )}
    </section>
  );
}
