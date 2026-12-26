import { useState } from "react";
import type { RemoteHost } from "../../shared/host-protocol";
import { LOOKS_GOOD, type MobileApprovalAsk, type MobileAsk, type MobileQuestionAsk } from "../../shared/mobile-protocol";
import { useT } from "../i18n/useT";
import { Button, ChoiceRow, TextInput } from "../components/ui/parts";
import { canThere } from "./remoteModel";
import { useRemoteStore } from "./remoteStore";

/** What agents on another host ask. That host decides what may be answered from here. */
export function RemoteAsks({ host, asks }: { host: RemoteHost; asks: MobileAsk[] }) {
  if (!asks.length) return null;
  return (
    <div className="flex max-h-[50%] shrink-0 flex-col gap-2 overflow-y-auto border-t border-[var(--divider)] px-4 py-3">
      {asks.map((ask) => (ask.kind === "approval" ? <Approval key={`${ask.terminalId}:${ask.requestId}`} host={host} ask={ask} /> : <Question key={`${ask.terminalId}:${ask.requestId}`} host={host} ask={ask} />))}
    </div>
  );
}

const CARD = "flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)] p-3";

function Approval({ host, ask }: { host: RemoteHost; ask: MobileApprovalAsk }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const may = canThere(host, "answer") && !busy;
  const tap = ask.risk === null && ask.allowVia.includes("tap");
  const answer = (decision: "allow_once" | "deny") => {
    setBusy(true);
    void useRemoteStore
      .getState()
      .act({ type: "answer_approval", terminalId: ask.terminalId, requestId: ask.requestId, decision, via: "tap" })
      .finally(() => setBusy(false));
  };
  return (
    <div className={CARD}>
      <span className="tc-body-sm text-[var(--text-primary)]">{ask.readBack}</span>
      {ask.detail && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] p-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]">{ask.detail}</pre>}
      {!tap && <span className="tc-meta">{t.rh.risky(host.name)}</span>}
      <div className="flex justify-end gap-2">
        <Button size="sm" disabled={!may} onClick={() => answer("deny")}>
          {t.rh.deny}
        </Button>
        {tap && (
          <Button size="sm" tone="primary" disabled={!may} onClick={() => answer("allow_once")}>
            {t.rh.allowOnce}
          </Button>
        )}
      </div>
    </div>
  );
}

type Answers = Record<string, string[]>;

export function Question({ host, ask, submit: send }: { host: RemoteHost; ask: MobileQuestionAsk; /** Where the answer goes, when not to the ask itself. */ submit?: (answers: Answers) => Promise<unknown> }) {
  const t = useT();
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const may = canThere(host, "answer") && !busy;
  const answers: Answers = Object.fromEntries(ask.questions.map((q) => [q.id, typed[q.id]?.trim() ? [...(q.multiSelect ? (picked[q.id] ?? []) : []), typed[q.id].trim()] : (picked[q.id] ?? [])]));
  const complete = ask.questions.every((q) => answers[q.id].length > 0);
  const submit = () => {
    if (!complete || !may) return;
    setBusy(true);
    void (send?.(answers) ?? useRemoteStore.getState().act({ type: "answer_question", terminalId: ask.terminalId, requestId: ask.requestId, answers, via: "tap" }))
      .finally(() => setBusy(false));
  };
  return (
    <div className={CARD}>
      {ask.questions.map((q) => {
        // Finished work takes "Looks good", or words to send it back with.
        const options = q.options ?? (q.kind === "check" ? [{ label: LOOKS_GOOD }] : []);
        return (
          <div key={q.id} className="flex flex-col gap-1.5">
            {q.header && <span className="tc-eyebrow">{q.header}</span>}
            <span className="tc-body-sm text-[var(--text-primary)]">{q.question}</span>
            {!ask.secret &&
              options.map((o, i) => {
                const on = (picked[q.id] ?? []).includes(o.label);
                return (
                  <ChoiceRow
                    key={o.label}
                    index={i}
                    marker={q.multiSelect ? "check" : "radio"}
                    label={o.label}
                    description={"description" in o ? o.description : undefined}
                    selected={on}
                    onPick={() => {
                      setPicked((p) => ({ ...p, [q.id]: q.multiSelect ? (on ? (p[q.id] ?? []).filter((x) => x !== o.label) : [...(p[q.id] ?? []), o.label]) : [o.label] }));
                      if (!q.multiSelect) setTyped((p) => ({ ...p, [q.id]: "" }));
                    }}
                  />
                );
              })}
            {!ask.secret && (q.allowOther || !options.length) && (
              <TextInput
                aria-label={t.rh.yourAnswer}
                placeholder={t.rh.yourAnswer}
                maxLength={1000}
                value={typed[q.id] ?? ""}
                onChange={(e) => {
                  const text = e.target.value;
                  setTyped((p) => ({ ...p, [q.id]: text }));
                  // One answer: typing one takes the pick back.
                  if (!q.multiSelect && text) setPicked((p) => ({ ...p, [q.id]: [] }));
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
                }}
              />
            )}
          </div>
        );
      })}
      {ask.secret ? (
        <span className="tc-meta">{t.rh.secret(host.name)}</span>
      ) : (
        <div className="flex justify-end">
          <Button size="sm" tone="primary" disabled={!complete || !may} onClick={submit}>
            {t.rh.answer}
          </Button>
        </div>
      )}
    </div>
  );
}
