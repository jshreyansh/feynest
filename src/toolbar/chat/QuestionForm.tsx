import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "../../i18n/useT";
import type { ChatQuestion } from "../../../shared/chat-events";
import type { PendingQuestion } from "../../../shared/chat-transcript";
import { AskHead, AskOption, askButtonClass, askButtonStyle } from "../../components/ask/AskCard";
import { useAskStore, type AskDraft, type AskProblem } from "../../stores/askStore";
import { AskProblemLine } from "./AskProblemLine";
import { answerOf, answerProblem, answersFor, canGoOn, decideDraft, skipStep, stepAfter, type QuestionDraft } from "./questionModel";
import "./questionForm.css";

/**
 * The agent's questions (Claude's AskUserQuestion, Codex's
 * request_user_input, Antigravity's ask_question), one card above the
 * message box, one question at a time. Numbered steps go to any of them, and
 * the last one sends them all: with some unanswered, the button says how
 * many go.
 *
 * Keys: 1–9 pick an option, Enter goes on outside prose inputs,
 * ⌘Enter sends from anywhere. Prose inputs keep Enter for a new line.
 * Picking a single choice moves to the next question by itself; it never
 * sends.
 */

const EMPTY: QuestionDraft = { picked: [], other: "", otherOn: false };

function QuestionStep({ question, draft, onChange, onPicked }: { question: ChatQuestion; draft: QuestionDraft; onChange: (draft: QuestionDraft) => void; onPicked: (draft: QuestionDraft) => void }) {
  const t = useT();
  const toggle = (label: string) => {
    if (question.multiSelect) {
      const picked = draft.picked.includes(label) ? draft.picked.filter((l) => l !== label) : [...draft.picked, label];
      onChange({ ...draft, picked });
    } else {
      onPicked({ ...draft, picked: [label], otherOn: false });
    }
  };
  const input = "tc-sq-ctl w-full bg-[color-mix(in_srgb,var(--bg)_60%,transparent)] px-2.5 py-2 text-[length:var(--text-base)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]";
  if (!question.options) {
    return (
      <label className="flex">
        <span className="sr-only">{question.question}</span>
        {question.secret ? <input
          type="password"
          value={draft.other}
          placeholder={t.chat_question_type_answer}
          onChange={(e) => onChange({ ...draft, other: e.target.value, otherOn: true })}
          className={input}
          style={{ boxShadow: "inset 0 0 0 1px var(--border)" }}
        /> : <textarea rows={3} value={draft.other} placeholder={t.chat_question_type_answer}
          onChange={(e) => onChange({ ...draft, other: e.target.value, otherOn: true })}
          className={input} style={{ boxShadow: "inset 0 0 0 1px var(--border)", resize: "vertical" }} />}
      </label>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" role={question.multiSelect ? "group" : "radiogroup"} aria-label={question.question}>
      {question.options.map((option, i) => (
        <AskOption
          key={option.label}
          multi={question.multiSelect}
          checked={draft.picked.includes(option.label)}
          label={option.label}
          description={option.description}
          recommended={option.recommended ? t.tb.recommended : undefined}
          hotkey={i < 9 ? String(i + 1) : undefined}
          onPick={() => toggle(option.label)}
        />
      ))}
      {question.allowOther && (
        <label className="tc-sq-ctl flex min-h-10 items-center gap-2.5 px-2.5" style={{ background: draft.otherOn ? "var(--accent-soft)" : "color-mix(in srgb, var(--text-primary) 4%, transparent)" }}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
            <path d="M3 13h3l7-7-3-3-7 7z" />
          </svg>
          <span className="sr-only">{t.chat_question_other}</span>
          {question.secret ? <input
            type="password"
            value={draft.other}
            placeholder={t.chat_question_other}
            onFocus={() => onChange({ ...draft, otherOn: true, picked: question.multiSelect ? draft.picked : [] })}
            onChange={(e) => onChange({ ...draft, other: e.target.value, otherOn: true, picked: question.multiSelect ? draft.picked : [] })}
            className="min-w-0 flex-1 bg-transparent py-2 text-[length:var(--text-base)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          /> : <textarea rows={1} value={draft.other} placeholder={t.chat_question_other}
            onFocus={() => onChange({ ...draft, otherOn: true, picked: question.multiSelect ? draft.picked : [] })}
            onChange={(e) => onChange({ ...draft, other: e.target.value, otherOn: true, picked: question.multiSelect ? draft.picked : [] })}
            className="min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[length:var(--text-base)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]" />}
        </label>
      )}
    </div>
  );
}

const EMPTY_DRAFT: AskDraft = { index: 0, answers: {} };

export function QuestionForm({
  pending,
  agentName,
  onSubmit,
  onSkip,
  draftKey,
  floating = false,
  inline = false,
  skippable = true,
  busy = false,
  problem = null,
  focus = false,
}: {
  pending: PendingQuestion;
  agentName: string;
  onSubmit: (answers: Record<string, string[]>) => void;
  onSkip: () => void;
  /** Where its draft is kept (askStore), so every place that shows this ask shares it. */
  draftKey?: string;
  /** Over the canvas, in the pill's own glass: one card, no stack behind it. */
  floating?: boolean;
  /** Inside something else, as on a task: no frame of its own, and no stack. */
  inline?: boolean;
  /** Whether a question can go unanswered. A task's waits until it's answered. */
  skippable?: boolean;
  /** Being sent: nothing changes until it's known whether it went. */
  busy?: boolean;
  /** Why it couldn't be sent; what was answered is still here. */
  problem?: AskProblem | null;
  /** You came to it on purpose, so it takes the keyboard. Otherwise it never takes it from what you're typing. */
  focus?: boolean;
}) {
  const t = useT();
  const questions = pending.questions;
  const total = questions.length;
  const [local, setLocal] = useState<AskDraft>(EMPTY_DRAFT);
  const kept = useAskStore((s) => (draftKey ? s.drafts[draftKey] : undefined));
  // A secret answer stays in this card: it isn't put anywhere it could be kept.
  const [secrets, setSecrets] = useState<Record<string, QuestionDraft>>({});
  const [refused, setRefused] = useState<AskProblem | null>(null);
  const state = draftKey ? (kept ?? EMPTY_DRAFT) : local;
  const index = Math.min(Math.max(0, state.index), Math.max(0, total - 1));
  const drafts = questions.map((q) => (q.secret ? secrets[q.id] : state.answers[q.id]) ?? EMPTY);
  const question = questions[index];
  const draft = drafts[index] ?? EMPTY;
  const frontRef = useRef<HTMLDivElement>(null);
  const advanceTimer = useRef<number | null>(null);
  const shownIndex = useRef<number | null>(null);

  // Each step starts at its question, within the single composer scroll owner.
  // Never scroll the surrounding conversation or the window.
  useLayoutEffect(() => {
    const front = frontRef.current;
    if (!front) return;
    const moved = shownIndex.current !== null && shownIndex.current !== index;
    shownIndex.current = index;
    const owner = front.closest<HTMLElement>(".tc-composer-sheets");
    if (owner && moved) owner.scrollTop += front.getBoundingClientRect().top - owner.getBoundingClientRect().top;
    if (!moved && !focus) return;
    // The button or option that had the keyboard went with the last step.
    const input = question && !question.options ? front.querySelector<HTMLElement>("textarea, input") : null;
    (input ?? front).focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, focus]);
  useEffect(
    () => () => {
      if (advanceTimer.current !== null) window.clearTimeout(advanceTimer.current);
    },
    [index],
  );

  if (total === 0 || !question) return null;

  const save = (next: { index?: number; drafts?: readonly QuestionDraft[] }) => {
    const from = next.drafts ?? drafts;
    const answers: Record<string, QuestionDraft> = {};
    const hidden: Record<string, QuestionDraft> = {};
    questions.forEach((q, i) => {
      if (from[i] && from[i] !== EMPTY) (q.secret ? hidden : answers)[q.id] = from[i];
    });
    const draft: AskDraft = { index: next.index ?? index, answers };
    setSecrets(hidden);
    setRefused(null);
    if (draftKey) useAskStore.getState().setDraft(draftKey, draft);
    else setLocal(draft);
  };
  const setDraft = (d: QuestionDraft) => save({ drafts: drafts.map((x, j) => (j === index ? d : x)) });
  const goTo = (to: number) => save({ index: to });
  const sendAll = (from: readonly QuestionDraft[] = drafts) => {
    const answers = answersFor(questions, from);
    if (busy || Object.keys(answers).length === 0) return;
    const wrong = answerProblem(questions, from);
    if (wrong) {
      save({ index: wrong.index, drafts: from });
      setRefused(wrong.problem);
      return;
    }
    onSubmit(answers);
  };
  const last = stepAfter(index, total) === "submit";
  const answeredCount = Object.keys(answersFor(questions, drafts)).length;
  const ready = last ? answeredCount > 0 : canGoOn(question, draft);
  const goOn = () => {
    if (busy || !ready) return;
    const step = stepAfter(index, total);
    if (step === "submit") sendAll();
    else goTo(step.question);
  };
  const skipOne = () => {
    const cleared = drafts.map((d, j) => (j === index ? EMPTY : d));
    const step = skipStep(questions, drafts, index);
    if ("next" in step) save({ index: step.next, drafts: cleared });
    else if ("submit" in step) {
      save({ drafts: cleared });
      sendAll(cleared);
    } else onSkip();
  };
  const decide = () => {
    const next = drafts.map((d, j) => (j === index ? decideDraft(t.chat_question_decide_answer) : d));
    const step = stepAfter(index, total);
    save({ drafts: next, index: step === "submit" ? index : step.question });
    // On the last one it goes, unless an earlier one was left open: then the button says how many would.
    if (step === "submit" && Object.keys(answersFor(questions, next)).length === total) sendAll(next);
  };
  // A single choice moves on by itself, after a beat to see it picked. The
  // last one waits for Send: what's sent can't be taken back.
  const pick = (d: QuestionDraft, moveOn: boolean) => {
    const picked = drafts.map((x, j) => (j === index ? d : x));
    save({ drafts: picked });
    if (advanceTimer.current !== null) window.clearTimeout(advanceTimer.current);
    advanceTimer.current = null;
    const step = stepAfter(index, total);
    if (!moveOn || step === "submit") return;
    advanceTimer.current = window.setTimeout(() => {
      advanceTimer.current = null;
      save({ index: step.question, drafts: picked });
    }, 220);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The canvas listens globally for single-key shortcuts.
    e.stopPropagation();
    if (busy) return;
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      sendAll();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      if (e.target instanceof HTMLTextAreaElement) return;
      // Enter on Skip or a step is that button's own press. On an option it goes on.
      if (e.target instanceof HTMLButtonElement && !e.target.matches('[role="radio"], [role="checkbox"]')) return;
      e.preventDefault();
      goOn();
      return;
    }
    if (!typing && question.options && /^[1-9]$/.test(e.key)) {
      const option = question.options[Number(e.key) - 1];
      if (!option) return;
      e.preventDefault();
      if (question.multiSelect) {
        const picked = draft.picked.includes(option.label) ? draft.picked.filter((l) => l !== option.label) : [...draft.picked, option.label];
        pick({ ...draft, picked }, false);
      } else pick({ ...draft, picked: [option.label], otherOn: false }, true);
    }
  };

  const quiet = "tc-sq-ctl inline-flex min-h-8 min-w-0 items-center px-2 py-1 text-[length:calc(12.5px*var(--chat-scale,1))] text-[var(--text-metadata)] hover:text-[var(--text-primary)] disabled:opacity-40";
  const send = !last ? t.chat_question_next : total === 1 ? t.chat_question_submit : answeredCount < total ? t.chat_question_send_some(answeredCount, total) : t.chat_question_send_n(answeredCount);

  return (
    <div
      ref={frontRef}
      tabIndex={-1}
      className={`tc-question-form flex flex-col ${inline ? "tc-ask-inline" : floating ? "" : "tc-behind"}`}
      onKeyDown={onKeyDown}
      role="form"
      aria-label={t.chat_question_title(agentName)}
      aria-busy={busy || undefined}
    >
      {total > 1 && (
        <nav className="tc-question-nav" aria-label={t.chat_question_steps}>
          {questions.map((q, i) => {
            const answered = answerOf(q, drafts[i] ?? EMPTY).length > 0;
            const name = q.header || q.question;
            return (
              <button
                key={q.id}
                type="button"
                disabled={busy}
                aria-current={i === index ? "step" : undefined}
                aria-label={t.chat_question_step(i + 1, name, answered)}
                title={name}
                data-answered={answered || undefined}
                onClick={() => goTo(i)}
              >
                <span className="tc-question-step" aria-hidden="true">{answered && i !== index ? <StepDone /> : i + 1}</span>
                {q.header && <span className="tc-question-step-name">{q.header}</span>}
              </button>
            );
          })}
        </nav>
      )}
      <AskHead kind="question" label={question.header || t.chat_question_title(agentName)} title={question.question} meta={total > 1 ? t.chat_question_count(index + 1, total) : undefined} />
      {question.why && <p className="px-3 pb-2 text-[length:calc(12.5px*var(--chat-scale,1))] leading-snug text-[var(--text-metadata)] [overflow-wrap:anywhere]">{question.why}</p>}
      {question.multiSelect && (
        <div className="px-[14px] pb-1.5 text-[length:calc(11.5px*var(--chat-scale,1))] text-[var(--text-metadata)]">
          {t.chat_question_pick_any}
          {draft.picked.length > 0 && ` · ${t.chat_question_chosen(draft.picked.length)}`}
        </div>
      )}
      {/* In the composer, the entire sheet scrolls together. */}
      <fieldset disabled={busy} className="tc-question-answers m-0 max-h-[34vh] min-h-0 min-w-0 overflow-y-auto border-0 px-3 pb-2 pt-0">
        <QuestionStep key={question.id} question={question} draft={draft} onChange={setDraft} onPicked={(d) => pick(d, true)} />
      </fieldset>
      <div className="tc-question-actions tc-ask-actions flex flex-wrap items-center gap-1 border-t border-[var(--border)] px-2.5 py-2">
        <AskProblemLine problem={refused ?? problem} />
        {skippable && (
          <button type="button" disabled={busy} className={quiet} onClick={skipOne}>
            {t.chat_question_skip}
          </button>
        )}
        <button type="button" disabled={busy} className={quiet} onClick={decide} title={t.chat_question_decide_hint}>
          <span className="truncate">{t.chat_question_decide(agentName.split(" ")[0])}</span>
        </button>
        <span className="flex-1" />
        <button type="button" disabled={!ready || busy} className={askButtonClass("primary")} style={askButtonStyle("primary")} onClick={goOn}>
          {busy ? t.dock.sending : send}
          {!busy && <span className="tc-mono text-[10px] opacity-60" aria-hidden="true">{last && total > 1 ? "⌘⏎" : "⏎"}</span>}
        </button>
      </div>
    </div>
  );
}

const StepDone = () => (
  <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3.5 8.5l3 3 6-7" />
  </svg>
);
