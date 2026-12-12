import { useMemo, useRef, useState } from "react";
import { BROWSER_LEVELS, DEFAULT_BROWSER_LEVEL, SWITCHABLE, approvalHost, effectiveLevel, type BrowserApproval, type BrowserLevel, type RiskKind } from "../../shared/browser-permission";
import { PickerPopover } from "../agents/AgentPicker";
import { wireEndsOf } from "../canvas/wireEnds";
import { useT } from "../i18n/useT";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useConnectionStore } from "../stores/connectionStore";
import { useNow } from "../tasks/useNow";
import { askerName } from "./BrowserAsk";
import { removeBrowserApproval, useBrowserApprovals } from "./browserApprovals";
import { useBrowserDrivingStore } from "./browserDriving";
import { setAgentBrowserLevel, setSiteRule, setTileBrowserLevel, setWorkdeskBrowserLevel, useSiteRuleFor, useSiteRules, useWorkdeskBrowserLevel } from "./browserLevels";

/**
 * The switch on a browser tile's bar for how freely agents act
 * (shared/browser-permission.ts): this tile's level, each wired agent's own
 * level (on every tile), and the workdesk's; and the steps allowed without
 * asking (for an agent's task, or always on a site), each of which can be taken
 * back. Main reads them before every action (src/browser/browserLevels.ts);
 * nothing here decides.
 */
export function useEffectiveBrowserLevel(cardId: string): { level: BrowserLevel; label: string } {
  const t = useT();
  const tile = useBrowserCardStore((s) => s.cards[cardId]?.agentLevel ?? null);
  const url = useBrowserCardStore((s) => s.cards[cardId]?.url ?? "");
  const workdesk = useWorkdeskBrowserLevel();
  const site = useSiteRuleFor(url);
  const level: BrowserLevel = effectiveLevel({ workdesk, tile, site: site?.rule.level ?? null });
  return { level, label: t.browser_level_names[level] ?? level };
}

export function BrowserLevelShieldIcon({ level }: { level: BrowserLevel }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d="M8 1.8l5 2v4c0 3.1-2.1 5.4-5 6.4-2.9-1-5-3.3-5-6.4v-4z" />
      {level === "full" ? null : level === "look" ? <circle cx="8" cy="7.6" r="1.6" /> : <path d="M5.8 7.8l1.6 1.6 2.9-3" />}
    </svg>
  );
}

export function BrowserLevelPicker({ cardId }: { cardId: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { level: shown, label: shownLabel } = useEffectiveBrowserLevel(cardId);
  return (
    <div className="flex min-w-[30px] shrink" onMouseDown={(e) => e.stopPropagation()}>
      <button
        ref={button}
        type="button"
        className="tc-br-btn tc-br-level"
        data-level={shown}
        aria-label={t.browser_level_button(shownLabel)}
        title={t.browser_level_button(shownLabel)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <BrowserLevelShieldIcon level={shown} />
        <span className="tc-br-level-name">{shownLabel}</span>
      </button>
      {open && button.current && (
        <PickerPopover
          anchor={button.current}
          align="right"
          width={340}
          label={t.browser_level_title}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) button.current?.focus();
          }}
        >
          <BrowserLevelPanel cardId={cardId} />
        </PickerPopover>
      )}
    </div>
  );
}

export function BrowserLevelPanel({ cardId }: { cardId: string }) {
  const t = useT();
  const tile = useBrowserCardStore((s) => s.cards[cardId]?.agentLevel ?? null);
  const workdesk = useWorkdeskBrowserLevel();
  const workdeskShown = workdesk ?? DEFAULT_BROWSER_LEVEL;
  const name = (l: BrowserLevel) => t.browser_level_names[l] ?? l;
  const agents = useTileAgents(cardId);
  return (
    <div className="flex flex-col gap-1 p-1" role="group" aria-label={t.browser_level_title}>
      <SiteSection cardId={cardId} />
      <Heading>{t.browser_level_tile}</Heading>
      <div role="radiogroup" aria-label={t.browser_level_tile}>
        <Choice checked={tile === null} label={t.browser_level_tile_follow} onPick={() => setTileBrowserLevel(cardId, null)} />
        {BROWSER_LEVELS.map((l) => (
          <Choice key={l} checked={tile === l} label={name(l)} detail={t.browser_level_details[l]} onPick={() => setTileBrowserLevel(cardId, l)} />
        ))}
      </div>
      {agents.length > 0 && (
        <>
          <Rule />
          <Heading>{t.browser_level_agents}</Heading>
          {agents.map((id) => (
            <AgentRow key={id} terminalId={id} workdesk={workdeskShown} />
          ))}
        </>
      )}
      <Rule />
      <Heading>{t.browser_level_workdesk}</Heading>
      <div role="radiogroup" aria-label={t.browser_level_workdesk}>
        {BROWSER_LEVELS.map((l) => (
          <Choice key={l} compact checked={workdeskShown === l} label={name(l)} title={t.browser_level_details[l]} onPick={() => setWorkdeskBrowserLevel(l === DEFAULT_BROWSER_LEVEL ? null : l)} />
        ))}
      </div>
      <p className="px-2 pb-1 pt-1.5 text-[11.5px] leading-snug text-[var(--text-metadata)]">{t.browser_level_note}</p>
      <Rule />
      <Approvals cardId={cardId} />
    </div>
  );
}

/** How agents act on this tile's site, whatever the workdesk's level; and the other sites' rules. */
function SiteSection({ cardId }: { cardId: string }) {
  const t = useT();
  const url = useBrowserCardStore((s) => s.cards[cardId]?.url ?? "");
  const host = approvalHost(url);
  const found = useSiteRuleFor(url);
  const rules = useSiteRules();
  const name = (l: BrowserLevel) => t.browser_level_names[l] ?? l;
  // The rule is the person's own for this host, or a domain it's in, or a bank's Look only.
  const own = found && !found.builtin ? found : null;
  const key = own?.host ?? host;
  const level = own?.rule.level ?? null;
  const allow = own?.rule.allow ?? [];
  const others = Object.entries(rules).filter(([h]) => h !== key);
  if (!host) return null;
  const toggle = (k: RiskKind) => setSiteRule(key!, level, allow.includes(k) ? allow.filter((x) => x !== k) : [...allow, k]);
  return (
    <div data-browser-site-rule={key}>
      <Heading>{t.browser_site_heading(key!)}</Heading>
      <div role="radiogroup" aria-label={t.browser_site_heading(key!)}>
        <Choice compact checked={level === null} label={found?.builtin ? t.browser_site_money : t.browser_site_follow} onPick={() => setSiteRule(key!, null, [])} />
        {BROWSER_LEVELS.map((l) => (
          <Choice key={l} compact checked={level === l} label={name(l)} title={t.browser_level_details[l]} onPick={() => setSiteRule(key!, l)} />
        ))}
      </div>
      {level === "full" && (
        <div className="ml-3 border-l border-[var(--border)] pl-1" role="group" aria-label={t.browser_site_allow_title}>
          {[...SWITCHABLE].map((k) => (
            <Check key={k} checked={allow.includes(k)} label={t.browser_site_allow[k] ?? k} onToggle={() => toggle(k)} />
          ))}
          <p className="px-2 pb-1 text-[11.5px] leading-snug text-[var(--text-metadata)]">{t.browser_site_allow_note}</p>
        </div>
      )}
      {others.length > 0 && (
        <ul className="m-0 mt-1 list-none p-0" aria-label={t.browser_site_others}>
          {others.map(([h, r]) => (
            <li key={h} className="flex items-center gap-2 rounded-md px-2 py-0.5" data-site-rule={h}>
              <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">
                <span className="tc-mono text-[var(--text-primary)]">{h}</span> · {r.level ? name(r.level) : t.browser_site_follow}
                {r.allow?.length ? ` · ${t.browser_site_allows(r.allow.length)}` : ""}
              </span>
              <button type="button" className="tc-rail-btn shrink-0 rounded-md px-2 py-0.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]" aria-label={t.browser_approval_remove_label(h)} onClick={() => setSiteRule(h, null, [])}>
                {t.browser_approval_remove}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Rule />
    </div>
  );
}

function Check({ checked, label, onToggle }: { checked: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="tc-rail-btn flex w-full items-start gap-2 rounded-md px-2 py-1 text-left" onClick={onToggle}>
      <span aria-hidden="true" className="tc-br-level-check mt-[3px]" data-on={checked || undefined} />
      <span className="min-w-0 flex-1 text-[12.5px] text-[var(--text-primary)]">{label}</span>
    </button>
  );
}

/** What agents may do without asking on this workdesk: this tile's site first. Remove takes one back. */
function Approvals({ cardId }: { cardId: string }) {
  const t = useT();
  const now = useNow();
  const here = approvalHost(useBrowserCardStore((s) => s.cards[cardId]?.url ?? "") ?? "");
  const all = useBrowserApprovals(now);
  const list = useMemo(() => [...all].sort((a, b) => Number(b.host === here) - Number(a.host === here) || a.host.localeCompare(b.host) || a.at - b.at), [all, here]);
  return (
    <div data-browser-approvals="">
      <Heading>{t.browser_approvals_title}</Heading>
      {list.length === 0 ? (
        <p className="px-2 pb-1 text-[11.5px] leading-snug text-[var(--text-metadata)]">{t.browser_approvals_empty}</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {list.map((a) => (
            <ApprovalRow key={a.id} approval={a} now={now} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ApprovalRow({ approval: a, now }: { approval: BrowserApproval; now: number }) {
  const t = useT();
  const kind = t.browser_approval_kind[a.kind] ?? a.kind;
  const scope = a.scope === "site"
    ? t.browser_approval_site(a.host)
    : t.browser_approval_task(askerName(a.actor, t), a.host, t.browser_approval_left(Math.max(1, Math.ceil(((a.until ?? now) - now) / 60_000))));
  return (
    <li className="flex items-center gap-2 rounded-md px-2 py-1" data-approval={a.id}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-[var(--text-primary)]" title={a.what}>{kind}</span>
        <span className="block truncate text-[11.5px] text-[var(--text-metadata)]" title={scope}>{scope}</span>
      </span>
      <button
        type="button"
        className="tc-rail-btn shrink-0 rounded-md px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        aria-label={t.browser_approval_remove_label(`${kind} · ${scope}`)}
        data-approval-remove=""
        onClick={() => removeBrowserApproval(a.id)}
      >
        {t.browser_approval_remove}
      </button>
    </li>
  );
}

/** Agents that can reach this tile: wired to it, driving it, or asking on it. */
function useTileAgents(cardId: string): string[] {
  const connections = useConnectionStore((s) => s.connections);
  const driving = useBrowserDrivingStore((s) => s.byCard[cardId]);
  return useMemo(() => {
    const ids = wireEndsOf("browser", cardId).filter((e) => e.kind === "terminal").map((e) => e.id);
    for (const actor of [driving?.driver, ...(driving?.asks ?? []).map((a) => a.actor)]) {
      if (actor?.startsWith("terminal:")) ids.push(actor.slice("terminal:".length));
    }
    return [...new Set(ids)];
    // wireEndsOf reads the connection store: a new wire is a new list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, connections, driving]);
}

function AgentRow({ terminalId, workdesk }: { terminalId: string; workdesk: BrowserLevel }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const own = useCanvasRegistryStore((s) => s.canvases.find((c) => c.id === s.activeCanvasId)?.browserAgentLevels?.[terminalId] ?? null);
  const name = (l: BrowserLevel) => t.browser_level_names[l] ?? l;
  const who = askerName(`terminal:${terminalId}`, t);
  const current = own ? name(own) : t.browser_level_agent_follow(name(workdesk));
  return (
    <div>
      <button type="button" className="tc-rail-btn flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{who}</span>
        <span className="min-w-0 shrink truncate text-[12px] text-[var(--text-secondary)]">{current}</span>
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-[var(--text-metadata)]" style={{ transform: open ? "rotate(180deg)" : undefined }}>
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div role="radiogroup" aria-label={who} className="mb-1 ml-3 border-l border-[var(--border)] pl-1">
          <Choice compact checked={own === null} label={t.browser_level_agent_follow(name(workdesk))} onPick={() => setAgentBrowserLevel(terminalId, null)} />
          {BROWSER_LEVELS.map((l) => (
            <Choice key={l} compact checked={own === l} label={name(l)} title={t.browser_level_details[l]} onPick={() => setAgentBrowserLevel(terminalId, l)} />
          ))}
        </div>
      )}
    </div>
  );
}

function Choice({ checked, label, detail, title, compact = false, onPick }: { checked: boolean; label: string; detail?: string; title?: string; compact?: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      data-pick=""
      title={title}
      className={`tc-rail-btn flex w-full items-start gap-2 rounded-md px-2 text-left ${compact ? "py-1" : "py-1.5"}`}
      onClick={onPick}
    >
      <span aria-hidden="true" className="tc-br-level-radio mt-[3px]" data-on={checked || undefined} />
      <span className="min-w-0 flex-1">
        <span className={`block text-[13px] ${checked ? "font-medium text-[var(--text-primary)]" : "text-[var(--text-primary)]"}`}>{label}</span>
        {detail && <span className="block text-[11.5px] leading-snug text-[var(--text-metadata)]">{detail}</span>}
      </span>
    </button>
  );
}

function Heading({ children }: { children: string }) {
  return <div className="tc-eyebrow px-2 pb-0.5 pt-1">{children}</div>;
}

function Rule() {
  return <div className="mx-1 my-1 h-px bg-[var(--border)]" />;
}
