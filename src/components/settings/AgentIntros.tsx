import { useMemo, type ReactNode } from "react";
import { Briefcase, Cloud, HardDrive, Plug, type LucideIcon } from "lucide-react";
import type { AcpRegistryAgent } from "../../../shared/custom-agents";
import { useT } from "../../i18n/useT";
import { agentIcon } from "../../toolbar/agentIcons";
import { MarkTile } from "./settingsKit";

/* What the empty parts of the Agents page show: what each thing is for, drawn
   with the real agents, and every example is a way to start. */

const Glyph = ({ icon: Icon }: { icon: LucideIcon }) => (
  <MarkTile name=""><Icon size={15} strokeWidth={1.75} /></MarkTile>
);

const RUNS = [["claude", "Claude Code"], ["codex", "Codex"], ["opencode", "OpenCode"]] as const;
const SOURCES = [
  { preset: "openrouter", icon: Cloud, words: "openrouter" },
  { preset: "ollama", icon: HardDrive, words: "ollama" },
  { preset: "custom-openai", icon: Plug, words: "api" },
] as const;
const ROW = [100 / 6, 50, 500 / 6];

/** Three lines, from each row to the middle, or from the middle to each row. */
function Wires({ out = false }: { out?: boolean }) {
  return (
    <svg className="st-wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {ROW.map((y) => {
        const d = out ? `M0,50 C55,50 45,${y} 100,${y}` : `M0,${y} C55,${y} 45,50 100,50`;
        return <g key={y}><path d={d} /><path d={d} className="st-wire-flow" /></g>;
      })}
    </svg>
  );
}

/** Where models can come from, joined to the agents that can use them. */
export function ConnectionsIntro({ onPick, action }: { onPick: (presetId: string) => void; action: ReactNode }) {
  const w = useT().cx.profiles;
  return (
    <div className="st-list">
      <div className="st-wiring">
        <div className="st-wiring-col">
          {SOURCES.map(({ preset, icon, words }) => (
            <button key={preset} type="button" className="st-pick" onClick={() => onPick(preset)}>
              <Glyph icon={icon} />
              <span className="flex min-w-0 flex-col">
                <span className="st-card-title">{w.sources[words].name}</span>
                <span className="tc-meta">{w.sources[words].why}</span>
              </span>
            </button>
          ))}
        </div>
        <Wires />
        <span className="st-hub">{w.oneConnection}</span>
        <Wires out />
        <div className="st-wiring-col">
          {RUNS.map(([id, name]) => (
            <div key={id} className="st-wiring-agent">
              <MarkTile src={agentIcon(id)} name={name} />
              <span className="st-card-title">{name}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="st-intro-foot">
        <span className="tc-meta">{w.noConnectionsHint}</span>
        {action}
      </div>
    </div>
  );
}

export interface ProfileExample {
  harnessId: "claude" | "codex";
  label: string;
  /** The connection it needs, if any. */
  preset?: string;
}

/** Three made-up profiles that show why you'd want one. */
export function ProfilesIntro({ onPick, action }: { onPick: (example: ProfileExample) => void; action: ReactNode }) {
  const w = useT().cx.profiles;
  const examples = [
    { harnessId: "claude", preset: "openrouter", icon: Cloud, ...w.examples.openrouter },
    { harnessId: "codex", preset: "ollama", icon: HardDrive, ...w.examples.ollama },
    { harnessId: "claude", preset: undefined, icon: Briefcase, ...w.examples.work },
  ] as const;
  return (
    <div className="st-list">
      <div className="st-grid st-grid-3 p-3.5">
        {examples.map(({ harnessId, preset, icon: Icon, name, why, runsOn }) => (
          <button key={name} type="button" className="st-pick st-example" onClick={() => onPick({ harnessId, label: name, preset })}>
            <span className="st-example-art" aria-hidden="true">
              <MarkTile large src={agentIcon(harnessId)} name={name} />
              <span className="st-example-wire" />
              <span className="st-example-runs"><Icon size={13} strokeWidth={1.75} />{runsOn}</span>
            </span>
            <span className="flex flex-col gap-0.5">
              <span className="st-card-title">{name}</span>
              <span className="tc-meta text-pretty">{why}</span>
            </span>
            <span className="st-example-go">{w.useExample}</span>
          </button>
        ))}
      </div>
      <div className="st-intro-foot">
        <span className="tc-meta">{w.noProfilesHint}</span>
        {action}
      </div>
    </div>
  );
}

function Lane({ agents, back = false, onPick }: { agents: AcpRegistryAgent[]; back?: boolean; onPick: (name: string) => void }) {
  return (
    <div className="st-lane">
      <div className="st-lane-track" data-back={back || undefined} style={{ animationDuration: `${agents.length * 5}s` }}>
        {[...agents, ...agents].map((agent, i) => (
          <button key={i} type="button" tabIndex={-1} className="st-lane-agent" title={agent.description} onClick={() => onPick(agent.name)}>
            {agent.icon
              ? <span className="st-tile st-tile-plate"><img src={agent.icon} alt="" draggable={false} /></span>
              : <MarkTile name={agent.name} />}
            {agent.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The registry going by. For the eye and the pointer: the button under it does the same for the keyboard. */
export function RegistryIntro({ agents, onPick, action }: { agents: AcpRegistryAgent[]; onPick: (name: string) => void; action: ReactNode }) {
  const w = useT().cx.customAgents;
  const [top, bottom] = useMemo(() => {
    const half = Math.ceil(agents.length / 2);
    return [agents.slice(0, half), agents.slice(half)];
  }, [agents]);
  return (
    <div className="st-list">
      <div className="st-lanes" aria-hidden="true">
        <Lane agents={top} onPick={onPick} />
        <Lane agents={bottom} back onPick={onPick} />
      </div>
      <div className="st-intro-foot">
        <span className="flex min-w-0 flex-col">
          <span className="st-card-title">{w.ready(agents.length)}</span>
          <span className="tc-meta">{w.readyHint}</span>
        </span>
        {action}
      </div>
    </div>
  );
}
