import { Button, Dropdown, Switch } from "../ui/parts";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, TerminalSquare } from "lucide-react";
import type { AgentCuratorCli, CuratorSetupStatus } from "../../../shared/curator";
import type { AgentChoice } from "../../tasks/useAgents";
import { showTerminalOnCanvas } from "../../utils/panToTerminal";
import { curatorPill, heldCount } from "./memoryModel";
import { usePanel } from "./panelContext";
import { Btn, runnerName } from "./parts";
import { errorText, useNightlyTidy } from "./useNightlyTidy";

const CURATOR_CLIS: readonly AgentCuratorCli[] = ["claude", "codex", "opencode"];
const KINDS = ["decision", "preference", "fact", "procedure"] as const;

/**
 * The curator, behind a pill in the panel's header: its state, what it did
 * today, and per kind whether it asks first. In v1 it always asks, so the
 * "On its own" side is shown and switched off.
 */
export function CuratorControl({ open, setOpen, agents, onChosen }: { open: boolean; setOpen: (v: boolean) => void; agents: AgentChoice[]; onChosen: (s: CuratorSetupStatus | null) => void }) {
  const { w, curator, reviews, when, nameOf } = usePanel();
  const wrap = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pill = curatorPill(curator);
  const choice = curator?.choice;
  const agentTerminal = choice?.runner === "agent" ? choice.terminal : null;
  const cli = choice?.runner === "agent" ? choice.cli : null;
  const agent = agentTerminal ? (agents.find((a) => a.id === agentTerminal) ?? null) : null;
  // The curator is one for the app; its terminal may sit on another workdesk, where only its CLI is known here.
  const name = agentTerminal ? (agent?.name ?? (cli ? runnerName(cli) : nameOf(`agent:${agentTerminal}`))) : "";
  const logWord = (type: string) => {
    const v = (w.curator.log as Record<string, unknown>)[type];
    return typeof v === "string" ? v : w.curator.log.other(type);
  };
  const label = pill === "none" ? w.curator.pill.none : agentTerminal ? `${w.curator.name}: ${name}` : w.curator.pill[pill];

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        pillRef.current?.focus();
      }
    };
    // Move focus onto the popover itself: a screen reader names it, and Tab goes on into its controls.
    popRef.current?.focus();
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open, setOpen]);

  return (
    <div className="mp-cur-wrap" ref={wrap}>
      <button ref={pillRef} type="button" className="mp-pill" data-state={pill} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} title={w.curator.pill[pill]}>
        <span className="mp-led" aria-hidden="true" />
        <span>{label}</span>
        <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
      </button>
      {open && (
        <div ref={popRef} className="mp-pop" role="dialog" aria-label={w.curator.name} tabIndex={-1}>
          {pill === "none" || !curator || !agentTerminal ? (
            <Assign agents={agents} onChosen={onChosen} />
          ) : (
            <>
              <div className="mp-pop-h">
                <span className="mp-led" data-state={pill} aria-hidden="true" />
                <b>{name}</b>
                <span className="mp-meta">{agent && cli ? runnerName(cli) : ""}</span>
              </div>
              <p className="mp-pop-p">{agent ? w.curator.sub(name, cli ? runnerName(cli) : "") : w.curator.subElsewhere(name)}</p>
              <p className="mp-pop-state" data-state={pill}>
                {curator.blocked
                  ? w.curator.blocked(curator.blocked)
                  : curator.curator.state === "busy"
                    ? w.curator.state.busy
                    : curator.curator.state === "review"
                      ? w.curator.state.review(curator.curator.count ?? 0)
                      : curator.curator.state === "deferred"
                        ? w.curator.state.deferred
                        : curator.curator.state === "unchanged"
                          ? w.curator.state.unchanged
                          : curator.curator.state === "failed"
                            ? w.curator.state.failed(curator.curator.reason ?? "")
                            : w.curator.state.idle}
              </p>
              {reviews && (
                <div className="mp-stats">
                  <div>
                    <b>{reviews.today.proposed}</b>
                    <span>{w.curator.stats.proposed}</span>
                  </div>
                  <div>
                    <b>{reviews.today.saved}</b>
                    <span>{w.curator.stats.saved}</span>
                  </div>
                  <div>
                    <b>{reviews.today.rejected}</b>
                    <span>{w.curator.stats.rejected}</span>
                  </div>
                  <div data-need={heldCount(reviews.items) > 0 || undefined}>
                    <b>{heldCount(reviews.items)}</b>
                    <span>{w.curator.stats.waiting}</span>
                  </div>
                </div>
              )}
              <div className="mp-pop-sec">
                <h5>{w.curator.kindsTitle}</h5>
                {KINDS.map((k) => (
                  <div key={k} className="mp-krow">
                    <span>{w.kinds.many[k]}</span>
                    <div className="mp-seg2" role="radiogroup" aria-label={w.kinds.many[k]}>
                      <button type="button" role="radio" aria-checked="true">
                        {w.curator.askMe}
                      </button>
                      <button type="button" role="radio" aria-checked="false" disabled title={w.curator.onItsOwnOff}>
                        {w.curator.onItsOwn}
                      </button>
                    </div>
                  </div>
                ))}
                <p className="mp-hint">{w.curator.onItsOwnOff}</p>
              </div>
              {reviews && (
                <div className="mp-pop-sec">
                  {reviews.log.length === 0 ? (
                    <p className="mp-hint">{w.curator.logEmpty}</p>
                  ) : (
                    <ul className="mp-log">
                      {reviews.log.slice(0, 5).map((e, i) => (
                        <li key={i}>
                          <span>{logWord(e.type)}</span>
                          <time>{when(e.at)}</time>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <p className="mp-pop-fine">{w.curator.provider(w.curator.providers[cli ?? ""] ?? cli ?? "", name)}</p>
              <div className="mp-pop-acts">
                {agent ? (
                  <Btn
                    size="sm"
                    onClick={() => {
                      setOpen(false);
                      showTerminalOnCanvas(agent.id);
                    }}
                  >
                    <TerminalSquare size={13} strokeWidth={1.8} aria-hidden="true" />
                    {w.curator.openTerminal}
                  </Btn>
                ) : (
                  <span className="mp-hint">{w.curator.notOnDesk}</span>
                )}
                {curator.curator.state === "busy" && (
                  <Btn size="sm" onClick={() => void window.feynest?.curator?.cancelRun?.().then((s) => onChosen(s ?? null))}>
                    {w.curator.stopRun}
                  </Btn>
                )}
                <Btn size="sm" disabled title={w.curator.pauseOff}>
                  {w.curator.pause}
                </Btn>
                <span className="mp-spacer" />
                <Btn
                  size="sm"
                  tone="quiet"
                  onClick={() => void window.feynest?.curator?.choose?.({ runner: "none" }).then((r) => onChosen(r?.status ?? null))}
                >
                  {w.curator.stopUsing}
                </Btn>
              </div>
              <ChangeAgent agents={agents} current={agentTerminal} onChosen={onChosen} />
            </>
          )}
          <NightlyTidy />
        </div>
      )}
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** The nightly tidy's settings. It works without an agent assigned, so it shows either way. */
function NightlyTidy() {
  const { w, when, place } = usePanel();
  const { state, failed, reload } = useNightlyTidy(place.workdeskId);
  const [busy, setBusy] = useState<"config" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const config = state?.config;
  if (!config && !failed) return null;

  const attempt = async (kind: "config" | "run", call: () => Promise<{ ok: boolean; reason?: string } | undefined>) => {
    if (busy) return;
    setBusy(kind);
    setError(null);
    try {
      const r = await call();
      if (!r?.ok) setError(w.tidy.failed(r?.reason ?? w.tidy.unknown));
    } catch (e) {
      setError(w.tidy.failed(errorText(e)));
    }
    await reload();
    setBusy(null);
  };
  const save = (patch: { enabled?: boolean; hour?: number }) => void attempt("config", async () => window.feynest?.curator?.setNightlyConfig?.(patch));

  return (
    <section className="mp-pop-sec mp-nightly" aria-label={w.tidy.nightly}>
      <div className="mp-nightly-row">
        <h5>{w.tidy.nightly}</h5>
        {config && <Switch checked={config.enabled} disabled={!!busy} onChange={(enabled) => save({ enabled })} label={w.tidy.nightly} />}
      </div>
      {config ? (
        <>
          {config.enabled && (
            <div className="mp-nightly-row">
              <span>{w.tidy.runHour}</span>
              <Dropdown
                value={String(config.hour)}
                disabled={!!busy}
                onChange={(hour) => save({ hour: Number(hour) })}
                label={w.tidy.runHour}
                options={HOURS.map((h) => ({ value: String(h), label: w.tidy.hour(h) }))}
              />
            </div>
          )}
          <div className="mp-nightly-row">
            <span className="mp-hint">{[config.lastSummary, when(config.lastRunAt)].filter(Boolean).join(" · ")}</span>
            <Button tone="quiet" busy={busy === "run"} disabled={!!busy} onClick={() => void attempt("run", async () => window.feynest?.curator?.runNightlyTidyNow?.(place.workdeskId))}>
              {busy === "run" ? w.tidy.running : w.tidy.runNow}
            </Button>
          </div>
        </>
      ) : (
        <p className="mp-hint">{w.tidy.unavailable}</p>
      )}
      {error && (
        <p className="mp-tidy-err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function curatorAgents(agents: AgentChoice[]) {
  return agents.filter((a) => (CURATOR_CLIS as readonly string[]).includes(a.type));
}

function Assign({ agents, onChosen }: { agents: AgentChoice[]; onChosen: (s: CuratorSetupStatus | null) => void }) {
  const { w } = usePanel();
  const can = curatorAgents(agents);
  const [pick, setPick] = useState(can.find((a) => !a.manager)?.id ?? can[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mp-assign">
      <b>{w.curator.noneTitle}</b>
      <p className="mp-pop-p">{w.curator.noneBody}</p>
      {can.length === 0 ? (
        <p className="mp-hint">{w.curator.noAgents}</p>
      ) : (
        <div className="mp-assign-row">
          <label className="mp-pick mp-pick-wide">
            <Dropdown value={pick} onChange={setPick} label={w.curator.pick}
              options={can.map((a) => ({ value: a.id, label: `${a.name} (${runnerName(a.type)}), ${a.folder}` }))} />
          </label>
          <Btn
            tone="primary"
            size="sm"
            disabled={!pick}
            onClick={async () => {
              const a = can.find((x) => x.id === pick);
              if (!a) return;
              const r = await window.feynest?.curator?.choose?.({ runner: "agent", terminal: a.id, cli: a.type as AgentCuratorCli });
              if (r && !r.ok) setError(w.curator.assignFailed(r.reason ?? ""));
              else setError(null);
              onChosen(r?.status ?? null);
            }}
          >
            {w.curator.assign}
          </Btn>
        </div>
      )}
      {error && <p className="mp-bad">{error}</p>}
    </div>
  );
}

function ChangeAgent({ agents, current, onChosen }: { agents: AgentChoice[]; current: string | null; onChosen: (s: CuratorSetupStatus | null) => void }) {
  const { w } = usePanel();
  const others = curatorAgents(agents).filter((a) => a.id !== current);
  if (others.length === 0) return null;
  return (
    <label className="mp-pick mp-pick-wide mp-change">
      <span>{w.curator.change}</span>
      <Dropdown value="" placeholder={w.curator.pick} label={w.curator.change}
        onChange={async (value) => {
          const a = others.find((x) => x.id === value);
          if (!a) return;
          const r = await window.feynest?.curator?.choose?.({ runner: "agent", terminal: a.id, cli: a.type as AgentCuratorCli });
          onChosen(r?.status ?? null);
        }} options={others.map((a) => ({ value: a.id, label: `${a.name} (${runnerName(a.type)})` }))} />
    </label>
  );
}
