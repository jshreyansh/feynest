import type { SecretAsk } from "../../../shared/secret-ask";
import { useT } from "../../i18n/useT";
import { answerSecretAsk, useSecretAskStore, useSecretAsks } from "../../stores/secretAskStore";
import { ago } from "../../tasks/taskWords";
import { useNow } from "../../tasks/useNow";
import { AskButton, AskFoot, AskHead } from "./AskCard";

const repoName = (repo: string) => repo.replace(/\/\.git\/?$/, "").split("/").filter(Boolean).pop() ?? repo;

/** A commit or push Feynest stopped because it holds a secret: where, with the secret hidden, and your answer. */
export function SecretAskCard({ ask, inline = false, disabled = false }: { ask: SecretAsk; inline?: boolean; disabled?: boolean }) {
  const t = useT();
  const now = useNow();
  const busy = useSecretAskStore((s) => s.answering.has(ask.id)) || disabled;
  return (
    <div className={inline ? "overflow-hidden" : "tc-sq-card overflow-hidden border border-[var(--border)] bg-[var(--surface)]"}>
      <AskHead kind="permission" label={t.secret_ask.label} title={t.secret_ask.title[ask.operation](repoName(ask.repo))} meta={ago(new Date(ask.at).toISOString(), now)} />
      <ul className="mx-3 mb-2 flex max-h-40 flex-col gap-2 overflow-auto">
        {ask.places.map((p) => (
          <li key={`${p.path}:${p.line}:${p.rule}`} className="tc-sq-ctl flex flex-col gap-0.5 bg-[color-mix(in_srgb,var(--bg)_60%,transparent)] px-2.5 py-2" style={{ boxShadow: "inset 0 0 0 1px var(--border)" }}>
            <span className="flex items-baseline gap-2 text-[length:calc(11.5px*var(--chat-scale,1))] text-[var(--text-secondary)]">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{`${p.path}:${p.line}`}</span>
              <span className="shrink-0 text-[var(--text-metadata)]">{t.secret_ask.rule[p.rule]}</span>
            </span>
            <code className="tc-mono text-[length:calc(12px*var(--chat-scale,1))] text-[var(--text-primary)] [overflow-wrap:anywhere]">{p.masked}</code>
          </li>
        ))}
        {ask.more > 0 && <li className="px-2.5 text-[length:calc(11.5px*var(--chat-scale,1))] text-[var(--text-metadata)]">{t.secret_ask.more(ask.more)}</li>}
      </ul>
      <AskFoot>
        <AskButton tone="primary" disabled={busy} onClick={() => void answerSecretAsk(ask.id, "keep")}>
          {t.secret_ask.keep}
        </AskButton>
        <AskButton disabled={busy} title={t.secret_ask.once_title} onClick={() => void answerSecretAsk(ask.id, "once")}>
          {t.secret_ask.once}
        </AskButton>
      </AskFoot>
    </div>
  );
}

/** On a terminal that isn't a chat. */
export function SecretAskStrip({ terminalId }: { terminalId: string }) {
  const asks = useSecretAsks(terminalId);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  if (!asks[0]) return null;
  return (
    <div className="nodrag nopan nowheel shrink-0 border-b border-[var(--border)] bg-[var(--surface)]" role="status" onMouseDown={stop} onPointerDown={stop} onDoubleClick={stop} onKeyDown={stop}>
      <SecretAskCard key={asks[0].id} ask={asks[0]} inline />
    </div>
  );
}
