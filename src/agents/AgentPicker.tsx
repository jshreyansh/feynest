import { pickerSide, pickerPlacement, type PickerSide } from "./pickerPlacement";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n/useT";
import { registerDismissLayer } from "../components/ui/dismissStack";
import { agentIcon } from "../toolbar/agentIcons";
import { DOCK_ENTRIES, DockIcon, useDockAvailability, type DockEntry } from "../toolbar/dockEntries";
import { selectEnabledProfiles, useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { selectEnabledCustomAgents, useCustomAgentsStore } from "../stores/customAgentsStore";
import { useAccountsStore } from "../stores/accountsStore";
import type { HarnessProfile, ModelConnectionView } from "../../shared/harness-profiles";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import "./agent-picker.css";

/**
 * Choosing an agent, wherever it's done: handing a task over, a folder's +,
 * the grid's +, who manages the workdesk. Agents that are here are rows; a
 * new one is a tile.
 */

const EDGE = 8;

/** A small panel by what opened it: below if it fits, else above; never off the window, never cut short while there's room. */
export function PickerPopover({ anchor, label, width = 320, align = "left", role = "dialog", beside = false, sideAnchor, onClose, onEscape, children }: { anchor: HTMLElement; label: string; width?: number; /** Which of its edges lines up with what opened it. */ align?: "left" | "right"; role?: "dialog" | "menu"; beside?: boolean; sideAnchor?: HTMLElement | null; onClose: (refocus: boolean) => void; onEscape?: () => boolean; children: ReactNode }) {
  const side = useRef<PickerSide | null>(null);
  const topOffset = useRef(0);
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const dismissId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    const put = () => {
      const rect = anchor.getBoundingClientRect();
      const boundary = sideAnchor?.getBoundingClientRect();
      const a = { left: boundary?.left ?? rect.left, right: boundary?.right ?? rect.right, top: rect.top, bottom: rect.bottom };
      const height = (inner.current?.offsetHeight ?? 0) + 14;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      if (beside) topOffset.current = Math.min(topOffset.current, viewport.height - EDGE - height - a.top);
      side.current ??= pickerSide(a, Math.min(width, window.innerWidth - EDGE * 2), height, viewport, beside);
      setPlace(pickerPlacement(a, width, height, viewport, side.current, align, topOffset.current));
    };
    put();
    const observer = new ResizeObserver(put);
    if (inner.current) observer.observe(inner.current);
    observer.observe(anchor);
    if (sideAnchor) observer.observe(sideAnchor);
    const resize = () => { side.current = null; topOffset.current = 0; put(); };
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", put, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", put, true);
    };
  }, [anchor, width, align, beside, sideAnchor]);
  useEffect(() => {
    const unregister = registerDismissLayer({
      id: `picker-popover:${dismissId}`,
      onDismiss: () => {
        if (!onEscapeRef.current?.()) onCloseRef.current(true);
      },
      contains: (target) => Boolean(ref.current?.contains(target) || anchor.contains(target)),
      dismissOnOutsideClick: false,
      dismissOnEscape: true,
    });
    const away = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onCloseRef.current(false);
    };
    // A press in a browser's page goes to the page, not this window; it blurs it.
    const blur = () => onCloseRef.current(false);
    window.addEventListener("mousedown", away, true);
    window.addEventListener("blur", blur);
    return () => {
      unregister();
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("blur", blur);
    };
  }, [anchor, dismissId]);
  // Once it's shown: what's hidden can't be focused.
  const placed = place !== null;
  useEffect(() => {
    if (!placed || ref.current?.contains(document.activeElement)) return;
    (ref.current?.querySelector<HTMLElement>("[data-pick][data-first]") ?? ref.current?.querySelector<HTMLElement>("[data-pick]:not([aria-disabled='true'])"))?.focus();
  }, [placed, children]);
  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      className="tc-menu-pop tc-ap"
      // It's in the page, but what opened it is still above it to React: pressing here isn't pressing there.
      onMouseDown={(e) => e.stopPropagation()}
      style={{ width, maxWidth: `calc(100vw - ${EDGE * 2}px)`, ...(place ?? { left: 0, top: 0, visibility: "hidden" as const }) }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          if (!onEscapeRef.current?.()) onCloseRef.current(true);
        } else arrowKeys(e);
      }}
    >
      <div ref={inner}>{children}</div>
    </div>,
    document.body,
  );
}

/** Up and down go from row to row, and left and right along a row of tiles. */
export function arrowKeys(e: KeyboardEvent<HTMLElement>): void {
  const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
  if (!step || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-pick]:not([aria-disabled='true']):not(:disabled)")];
  const rowOf = (el: HTMLElement) => el.closest<HTMLElement>("[data-pick-row]") ?? el;
  const now = document.activeElement as HTMLElement;
  const at = all.indexOf(now);
  if (all.length === 0) return;
  e.preventDefault();
  if (at < 0) return void all[0].focus();
  const along = all.filter((el) => rowOf(el) === rowOf(now));
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") return void along[(along.indexOf(now) + step + along.length) % along.length].focus();
  const rows = [...new Set(all.map(rowOf))];
  const row = rows[(rows.indexOf(rowOf(now)) + step + rows.length) % rows.length];
  all.find((el) => rowOf(el) === row)?.focus();
}

export function PickerHeading({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return (
    <div className="tc-ap-head">
      <span>{children}</span>
      {trailing}
    </div>
  );
}

/** The top of a chooser's second step: back to the list, and whose options these are. */
export function LaunchStepHeader({ entry, label, onBack }: { entry: DockEntry; label: string; onBack: () => void }) {
  const t = useT();
  return (
    <div className="tc-ap-subhead">
      <button type="button" data-pick="" aria-label={t.back} className="tc-ap-back" onClick={onBack}>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 3.5L5.5 8 10 12.5" />
        </svg>
      </button>
      <DockIcon art={entry.art} scale={0.72} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">{label}</span>
    </div>
  );
}

/** Strip redundant protocol suffixes like "(Claude API)" for cleaner secondary labels. */
export function compactConnectionName(name?: string): string | undefined {
  if (!name) return undefined;
  return name.replace(/\s*\((Claude|OpenAI)\s+API\)/gi, "").trim() || name;
}

function RowAffordance({ kind }: { kind: "launch" | "next" }) {
  return (
    <svg
      className="tc-ap-arrow"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "launch" ? (
        <path d="M3.5 8h9M8.5 4l4 4-4 4" />
      ) : (
        <path d="M6 3.5L10.5 8 6 12.5" />
      )}
    </svg>
  );
}

/** An agent that's here. */
export function AgentOption({
  type,
  iconUrl,
  name,
  badge,
  detail,
  trailing,
  affordance,
  accentDot,
  first,
  role,
  disabled,
  title,
  onPick,
}: {
  type: string;
  iconUrl?: string;
  name: string;
  badge?: string;
  detail?: string;
  trailing?: ReactNode;
  affordance?: "launch" | "next";
  accentDot?: boolean;
  first?: boolean;
  role?: "menuitem";
  disabled?: boolean;
  title?: string;
  onPick: () => void;
}) {
  const iconSrc = iconUrl ?? agentIcon(type);
  return (
    <button
      type="button"
      role={role}
      data-pick=""
      data-first={first ? "" : undefined}
      aria-disabled={disabled || undefined}
      title={title}
      className={`tc-ap-row${disabled ? " opacity-50 cursor-default" : ""}`}
      onClick={() => !disabled && onPick()}
    >
      <span className="tc-ap-mark relative">
        {iconSrc ? (
          <img
            src={iconSrc}
            alt=""
            width={16}
            height={16}
            draggable={false}
            className={iconUrl ? "h-[16px] w-[16px] rounded-[4px] bg-white/92 object-contain p-[1.5px]" : "h-[16px] w-[16px] rounded-[3px] object-contain"}
          />
        ) : (
          <span className="inline-flex h-[16px] w-[16px] items-center justify-center rounded-[4px] border border-[var(--border)] text-[9.5px] font-semibold text-[var(--text-secondary)]">
            {(name.trim()[0] ?? "A").toUpperCase()}
          </span>
        )}
        {accentDot && (
          <span
            aria-hidden="true"
            className="absolute -bottom-[2px] -right-[2px] h-[7px] w-[7px] rounded-full border border-[var(--surface)]"
            style={{ background: "var(--accent)" }}
          />
        )}
      </span>
      <span className="tc-ap-words">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{name}</span>
          {badge && <span className="tc-ap-badge">{badge}</span>}
        </span>
        {detail && <span className="tc-ap-detail truncate">{detail}</span>}
      </span>
      {trailing ?? (affordance && !disabled ? <RowAffordance kind={affordance} /> : null)}
    </button>
  );
}

/** A new agent of each kind, plus Named Harness Profiles (T-98) and ACP Registry / Custom CLI agents (T-99). */
export function NewAgentTiles({ role, actionLabel, onPick }: { role?: "menuitem"; /** What picking one does, for screen readers: "New chat with Codex". */ actionLabel: (name: string) => string; onPick: (entry: DockEntry, profile?: HarnessProfile, customAgent?: CustomAgentRecord) => void }) {
  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const connections = useHarnessProfilesStore((s) => s.connections);
  const allCustomAgents = useCustomAgentsStore((s) => s.agents);
  const agentEntries = DOCK_ENTRIES.filter((e) => e.group === "agents");
  const enabledProfiles = selectEnabledProfiles(allProfiles);
  const enabledCustomAgents = selectEnabledCustomAgents(allCustomAgents);
  const connectionById = new Map<string, ModelConnectionView>(connections.map((c) => [c.id, c]));
  const customDockStub: DockEntry = {
    id: "shell",
    group: "agents",
    art: { icon: agentIcon("shell") ?? "" },
    label: () => "Custom Agent",
    terminalType: "custom",
    create: () => null,
  };

  return (
    <>
      <div className="tc-ap-tiles" data-pick-row="">
        {agentEntries.map((entry) => (
          <NewAgentTile key={entry.id} entry={entry} role={role} actionLabel={actionLabel} onPick={(picked) => onPick(picked)} />
        ))}
      </div>
      {enabledProfiles.length > 0 && (
        <div className="mt-2">
          <PickerHeading>Profiles</PickerHeading>
          <div className="tc-ap-list">
            {enabledProfiles.map((profile) => {
              const entry = agentEntries.find((e) => e.terminalType === profile.harnessId);
              if (!entry) return null;
              return (
                <NewProfileOption
                  key={profile.id}
                  entry={entry}
                  profile={profile}
                  connection={profile.connectionId ? connectionById.get(profile.connectionId) : undefined}
                  role={role}
                  actionLabel={actionLabel}
                  onPick={() => onPick(entry, profile)}
                />
              );
            })}
          </div>
        </div>
      )}
      {enabledCustomAgents.length > 0 && (
        <div className="mt-2">
          <PickerHeading>ACP &amp; Custom CLIs</PickerHeading>
          <div className="tc-ap-list">
            {enabledCustomAgents.map((agent) => {
              const detailParts = [
                agent.protocol === "acp" ? "ACP" : "CLI",
                agent.source === "acp-registry"
                  ? agent.registryVersion
                    ? `v${agent.registryVersion}`
                    : "Registry"
                  : agent.command,
              ].filter(Boolean);
              return (
                <AgentOption
                  key={agent.id}
                  type="custom"
                  iconUrl={agent.iconUrl}
                  name={agent.name}
                  detail={detailParts.join(" · ")}
                  affordance="next"
                  role={role}
                  title={actionLabel(agent.name)}
                  onPick={() => onPick(customDockStub, undefined, agent)}
                />
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

function NewProfileOption({
  entry,
  profile,
  connection,
  role,
  actionLabel,
  onPick,
}: {
  entry: DockEntry;
  profile: HarnessProfile;
  connection?: ModelConnectionView;
  role?: "menuitem";
  actionLabel: (name: string) => string;
  onPick: () => void;
}) {
  const t = useT();
  const { missing, title } = useDockAvailability(entry);
  const accounts = useAccountsStore((s) => s.accounts);
  const boundAccount = profile.accountId ? accounts.find((a) => a.id === profile.accountId) : undefined;
  const accountBadge = !connection
    ? boundAccount
      ? `Sign-in: ${boundAccount.label}`
      : profile.accountId || profile.homeDir
        ? "Isolated account"
        : undefined
    : undefined;
  const detailParts = [
    compactConnectionName(connection?.name),
    profile.defaultModel ?? connection?.defaultModel,
    accountBadge,
  ].filter(Boolean);
  const detail = missing
    ? t.agent_not_installed
    : detailParts.length > 0
      ? detailParts.join(" · ")
      : entry.label(t);

  return (
    <AgentOption
      type={profile.harnessId}
      name={profile.label}
      detail={detail}
      accentDot
      affordance="next"
      role={role}
      disabled={missing}
      title={missing ? (title ?? t.agent_not_installed) : actionLabel(profile.label)}
      onPick={onPick}
    />
  );
}

function NewAgentTile({ entry, role, actionLabel, onPick }: { entry: DockEntry; role?: "menuitem"; actionLabel: (name: string) => string; onPick: (entry: DockEntry) => void }) {
  const t = useT();
  const { missing, title } = useDockAvailability(entry);
  const name = entry.label(t);
  return (
    <button
      type="button"
      role={role}
      data-pick=""
      className="tc-ap-tile"
      aria-disabled={missing || undefined}
      aria-label={missing ? `${name}: ${t.agent_not_installed}` : actionLabel(name)}
      title={missing ? (title ?? t.agent_not_installed) : actionLabel(name)}
      onClick={() => !missing && onPick(entry)}
    >
      <DockIcon art={entry.art} scale={0.92} />
      <span>{name}</span>
      {missing && <small>{t.agent_not_installed}</small>}
    </button>
  );
}
