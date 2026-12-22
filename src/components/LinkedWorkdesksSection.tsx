import { useEffect, useId, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import {
  formatWorkdeskAddress,
  sameWorkdeskAddress,
  type LinkCanSend,
  type LinkWhenAsleep,
  type UpdateWorkdeskLinkInput,
  type ViewerWhoCanStart,
  type WorkdeskLinkTarget,
  type WorkdeskLinkView,
  type WorkdeskPartnerStatus,
} from "../../shared/workdesk-links";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useActiveWorkdeskLinks, useWorkdeskLinksStore } from "../stores/workdeskLinksStore";
import { confirmAsync } from "./ui/confirmAsync";
import { Button, Segmented } from "./ui/parts";

const STATUS_LABEL: Record<WorkdeskPartnerStatus, string> = { online: "Online", asleep: "Asleep", offline: "Offline" };

const WHO_OPTIONS: { value: ViewerWhoCanStart; label: string }[] = [
  { value: "both", label: "Both" },
  { value: "this_only", label: "This desk" },
  { value: "partner_only", label: "Partner" },
];
const SEND_OPTIONS: { value: LinkCanSend; label: string }[] = [
  { value: "messages_only", label: "Messages only" },
  { value: "messages_and_followups", label: "Messages & follow-ups" },
];
const ASLEEP_OPTIONS: { value: LinkWhenAsleep; label: string }[] = [
  { value: "ask", label: "Ask first" },
  { value: "wake", label: "Wake" },
  { value: "hold", label: "Hold" },
];

const hostLabel = (hostId: string, hostName: string) => (hostId === "self" ? "This Mac" : hostName || "Paired Mac");

function rulesSummary(link: WorkdeskLinkView): string {
  const who = { both: "Both can start", this_only: "Only this desk can start", partner_only: "Only the partner can start" }[link.whoCanStart];
  return `${who} · Follow-ups ${link.canSend === "messages_and_followups" ? "on" : "off"}`;
}

function StatusDot({ status }: { status: WorkdeskPartnerStatus }) {
  return (
    <span
      aria-hidden="true"
      className="h-[7px] w-[7px] shrink-0 rounded-full"
      style={
        status === "offline"
          ? { boxShadow: "inset 0 0 0 1.5px var(--text-muted)" }
          : { background: status === "online" ? "var(--status-ok)" : "var(--text-muted)" }
      }
    />
  );
}

/**
 * The workdesks this one's Manager may talk to. A link is one record shared
 * by its two workdesks, so a change made here shows in the other's settings.
 */
export function LinkedWorkdesksSection() {
  const activeCanvasId = useCanvasRegistryStore((s) => s.activeCanvasId);
  useActiveWorkdeskLinks();
  // What's asleep or online may have changed since these were last read.
  useEffect(() => {
    const store = useWorkdeskLinksStore.getState();
    if (activeCanvasId && !store.loading) void store.load(activeCanvasId);
  }, [activeCanvasId]);
  return <LinkedWorkdesks key={activeCanvasId} workdeskId={activeCanvasId} />;
}

function LinkedWorkdesks({ workdeskId }: { workdeskId: string }) {
  const links = useWorkdeskLinksStore((s) => s.links);
  const targets = useWorkdeskLinksStore((s) => s.targets);
  const loading = useWorkdeskLinksStore((s) => s.loading);
  const error = useWorkdeskLinksStore((s) => s.error);
  const load = useWorkdeskLinksStore((s) => s.load);
  const [picking, setPicking] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const others = targets.filter((x) => !sameWorkdeskAddress(x.address, { hostId: "self", workdeskId }));

  return (
    <section aria-label="Linked workdesks" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="tc-eyebrow">Linked workdesks</div>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
            Shared pair rules. Editing or unlinking here updates both workdesks.
          </p>
        </div>
        {!picking && others.length > 0 && (
          <Button className="shrink-0" leading={<Plus size={12} strokeWidth={1.75} aria-hidden="true" />} onClick={() => setPicking(true)}>
            Link a workdesk
          </Button>
        )}
      </div>

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 text-[12px] text-[var(--status-err-ink)]">
          <span className="min-w-0 break-words">{error}</span>
          <Button tone="quiet" busy={loading} onClick={() => void load(workdeskId)}>
            Try again
          </Button>
        </div>
      )}

      {picking && (
        <LinkPicker
          workdeskId={workdeskId}
          targets={others}
          onClose={() => setPicking(false)}
          onLinked={(link) => {
            setPicking(false);
            setExpanded(link.id);
          }}
        />
      )}

      {links.length > 0 ? (
        <div className="flex flex-col gap-2">
          {links.map((link) => (
            <PartnerRow
              key={link.id}
              link={link}
              workdeskId={workdeskId}
              open={expanded === link.id}
              onToggle={() => setExpanded(expanded === link.id ? null : link.id)}
            />
          ))}
        </div>
      ) : (
        !picking &&
        !error && (
          <p className="rounded-[var(--radius-card)] bg-[var(--surface-inset)] px-3.5 py-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
            {loading
              ? "Looking for workdesks..."
              : others.length > 0
                ? "No linked workdesks yet. Link one so the two Managers can message each other and hand over follow-ups."
                : "This is the only workdesk so far. Create another to link the two."}
          </p>
        )
      )}
    </section>
  );
}

function RuleRow<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: { value: V; label: string }[];
  onChange: (next: V) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <span className="text-[12px] text-[var(--text-secondary)]">{label}</span>
      <Segmented
        as="radio"
        label={label}
        value={value}
        options={options}
        onChange={(next) => {
          if (next !== value) onChange(next);
        }}
      />
    </div>
  );
}

function PartnerRow({ link, workdeskId, open, onToggle }: { link: WorkdeskLinkView; workdeskId: string; open: boolean; onToggle: () => void }) {
  const updateLink = useWorkdeskLinksStore((s) => s.updateLink);
  const removeLink = useWorkdeskLinksStore((s) => s.removeLink);
  const [unlinking, setUnlinking] = useState(false);
  const panelId = useId();
  const change = (rule: Pick<UpdateWorkdeskLinkInput, "whoCanStart" | "canSend" | "whenAsleep">) =>
    void updateLink({ linkId: link.id, viewerWorkdeskId: workdeskId, ...rule });
  const unlink = async () => {
    const ok = await confirmAsync({
      title: `Unlink ${link.partnerName}?`,
      body: "Both workdesks will stop exchanging messages and follow-ups.",
      confirmLabel: "Unlink",
      confirmTone: "danger",
      focusCancel: true,
    });
    if (!ok) return;
    setUnlinking(true);
    // Once it's gone, so is this row.
    if (!(await removeLink(link.id, workdeskId))) setUnlinking(false);
  };
  return (
    <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)]">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-[var(--fill-hover)]"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-[13px] font-medium text-[var(--text-primary)]">{link.partnerName}</span>
            <span className="max-w-[40%] shrink-0 truncate rounded-full bg-[var(--fill-selected)] px-1.5 py-px text-[11px] text-[var(--text-secondary)]">
              {hostLabel(link.partner.hostId, link.partnerHostName)}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <StatusDot status={link.partnerStatus} />
              {STATUS_LABEL[link.partnerStatus]}
            </span>
          </span>
          <span className="truncate text-[12px] text-[var(--text-muted)]">{rulesSummary(link)}</span>
        </span>
        <ChevronDown
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className={`shrink-0 text-[var(--text-muted)] transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div id={panelId} className="flex flex-col gap-2.5 border-t border-[var(--divider)] px-3 py-3">
          <RuleRow label="Who can start" value={link.whoCanStart} options={WHO_OPTIONS} onChange={(whoCanStart) => change({ whoCanStart })} />
          <RuleRow label="Can send" value={link.canSend} options={SEND_OPTIONS} onChange={(canSend) => change({ canSend })} />
          <RuleRow label="When asleep" value={link.whenAsleep} options={ASLEEP_OPTIONS} onChange={(whenAsleep) => change({ whenAsleep })} />
          <div className="flex items-center justify-between gap-3 pt-0.5">
            <p className="min-w-0 text-[11px] leading-snug text-[var(--text-muted)]">Private files, drafts, and terminals never cross a link.</p>
            <Button tone="quiet" busy={unlinking} className="shrink-0 !text-[var(--status-err-ink)]" onClick={() => void unlink()}>
              Unlink
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function groupByHost(targets: readonly WorkdeskLinkTarget[]): { hostId: string; label: string; targets: WorkdeskLinkTarget[] }[] {
  const groups = new Map<string, WorkdeskLinkTarget[]>();
  for (const x of targets) groups.set(x.address.hostId, [...(groups.get(x.address.hostId) ?? []), x]);
  return [...groups]
    .map(([hostId, list]) => ({ hostId, label: hostLabel(hostId, list[0].hostName), targets: list }))
    .sort((a, b) => Number(b.hostId === "self") - Number(a.hostId === "self") || a.label.localeCompare(b.label));
}

/** Which workdesk to link, then a plain yes: nothing is linked by picking alone. */
function LinkPicker({
  workdeskId,
  targets,
  onClose,
  onLinked,
}: {
  workdeskId: string;
  targets: readonly WorkdeskLinkTarget[];
  onClose: () => void;
  onLinked: (link: WorkdeskLinkView) => void;
}) {
  const createLink = useWorkdeskLinksStore((s) => s.createLink);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const picked = targets.find((x) => !x.linked && formatWorkdeskAddress(x.address) === pickedKey) ?? null;
  const confirm = async () => {
    if (!picked || busy) return;
    setBusy(true);
    const link = await createLink({ fromWorkdeskId: workdeskId, partner: picked.address, userApproved: true });
    setBusy(false);
    if (link) onLinked(link);
  };
  return (
    <div className="flex flex-col gap-2.5 rounded-[var(--radius-card)] bg-[var(--surface-inset)] p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12px] font-medium text-[var(--text-primary)]">Pick a workdesk to link</span>
        {!picked && (
          <Button tone="quiet" onClick={onClose}>
            Cancel
          </Button>
        )}
      </div>
      <div className="flex max-h-[220px] flex-col gap-2.5 overflow-y-auto">
        {groupByHost(targets).map((group) => (
          <div key={group.hostId} role="group" aria-label={group.label} className="flex flex-col gap-0.5">
            <div className="px-2 pb-0.5 text-[11px] text-[var(--text-muted)]">{group.label}</div>
            {group.targets.map((x) => {
              const key = formatWorkdeskAddress(x.address);
              return (
                <button
                  key={key}
                  type="button"
                  disabled={x.linked || busy}
                  aria-pressed={key === pickedKey}
                  onClick={() => setPickedKey(key)}
                  className="flex min-h-8 items-center gap-2 rounded-[var(--radius-ctrl)] px-2 text-left text-[13px] text-[var(--text-primary)] enabled:hover:bg-[var(--fill-hover)] disabled:text-[var(--text-muted)] aria-pressed:bg-[var(--fill-selected)]"
                >
                  <StatusDot status={x.status} />
                  <span className="min-w-0 flex-1 truncate">{x.name}</span>
                  <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{x.linked ? "Linked" : STATUS_LABEL[x.status]}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {picked && (
        <div role="group" aria-label="Confirm the link" className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--divider-strong)] bg-[var(--surface-card)] p-3">
          <div>
            <div className="break-words text-[13px] font-medium text-[var(--text-primary)]">{`Link this workdesk with ${picked.name}?`}</div>
            <p className="mt-0.5 text-[12px] leading-snug text-[var(--text-secondary)]">
              Their Managers can then exchange messages and follow-ups. You can change the rules after linking.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button disabled={busy} onClick={() => setPickedKey(null)}>
              Cancel
            </Button>
            <Button tone="primary" busy={busy} onClick={() => void confirm()}>
              Confirm link
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
