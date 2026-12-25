// Real renderer components; bridge calls are captured locally, never sent to a user app.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ComposerBox, type Attachments } from "../../src/toolbar/chat/Composer";
import { QuestionForm } from "../../src/toolbar/chat/QuestionForm";
import { Activity } from "../../src/toolbar/chat/Activity";
import { NeedsYou } from "../../src/toolbar/chat/NeedsYou";
import { useDockAsks } from "../../src/toolbar/chat/useDockAsks";
import { useAskStore } from "../../src/stores/askStore";
import { useTaskStore } from "../../src/tasks/taskStore";
import { useProjectStore } from "../../src/stores/projectStore";
import { useManagerChatStore } from "../../src/stores/managerChatStore";
import { useAgentActivityStore } from "../../src/stores/agentActivityStore";
import { useJobBarUi } from "../../src/toolbar/chat/useJobBar";
import { EMPTY_TRANSCRIPT } from "../../shared/chat-transcript";
import { makeTask, parseNewTask } from "../../shared/task-ops";
import type { ChatQuestion } from "../../shared/chat-events";
import "../../src/index.css";

const now = new Date().toISOString();
const calls: unknown[] = [];
const qa = window as unknown as { qa: { calls: unknown[]; reset: (mode: string, theme: string) => void } };
const text = "Keep this complete answer readable. ".repeat(12) + "END OF ANSWER";
const questions: ChatQuestion[] = [
  { id: "scope", header: "Scope", question: "Which direction should this work take? " + "Consider the options and their details. ".repeat(6), multiSelect: false, allowOther: true, secret: false,
    options: [{ label: "Continue with review", description: "A complete description that must wrap without being clipped. ".repeat(6) }, { label: "Rework before release", description: "Keep the controls reachable while reading a long question." }] },
  { id: "detail", header: "Detailed answer", question: "Explain the remaining work in your own words.", options: null, multiSelect: false, allowOther: true, secret: false },
  { id: "secret", header: "Secret", question: "A masked answer stays masked on review.", options: null, multiSelect: false, allowOther: true, secret: true },
];
let seq = 0;
const task = makeTask(parseNewTask({ title: "Verify a task with several parts and long worker names" }), { id: "tray-fixture", n: 64, workdesk: "qa" }, { at: now, by: "user", newId: () => `id-${seq++}` });
task.parts = [
  { id: "review", text: "Inspect every attachment and keep this long part name fully readable", state: "doing" },
  { id: "queued", text: "Test the next step after the same worker finishes its current part", state: "todo" },
  { id: "done", text: "Confirm all controls remain reachable above the composer", state: "done" },
];
task.tries = [
  { id: "whole", n: 1, part: null, terminal: "mgr", name: "Manager", state: "working", at: now },
  { id: "one", n: 2, part: "review", terminal: "worker", name: "Worker with a deliberately long descriptive name", state: "working", at: now },
  { id: "two", n: 3, part: "queued", terminal: "worker", name: "Worker", state: "queued", at: now },
];
task.requests = [
  { id: "approval", kind: "approve", try: "one", by: "terminal:worker", byName: "Reviewer", at: now, text: "Review the exact action before approving. ".repeat(8), why: "The full words must be visible before any approval." },
];
const attachments: Attachments = { items: [], busy: false, pick() {}, addFiles() {}, addPaths() {}, addScreenshot() {}, remove() {}, clear() {} };
const bridge = { app: { setQuitOnLastWindowClosed() {} }, chat: {
  stopJob: async (...args: unknown[]) => { calls.push(["stopJob", ...args]); return true; },
  openJobTile: async (...args: unknown[]) => { calls.push(["openJobTile", ...args]); return { ok: true }; },
  jobOutput: async () => Array.from({ length: 35 }, (_, i) => `Output line ${i + 1}: ${"readable output ".repeat(8)}`).join("\n"),
}, tasks: { answer: async (...args: unknown[]) => { calls.push(["answerTask", ...args]); return { ok: true, value: task }; } },
delegations: { list: async () => [], cancel: async () => ({ ok: true }), onChanged: () => () => {} },
wakes: { snapshot: async () => ({ subscribers: {} }), deliverNow: async () => ({ ok: true }), dismiss: async () => ({ ok: true }), promoteToTask: async () => ({ ok: true }), onChanged: () => () => {} },
workdeskLinks: { list: async () => ({ ok: true, value: [] }), targets: async () => ({ ok: true, value: [] }), messages: async () => ({ ok: true, value: [] }), onChanged: () => () => {}, onMessageChanged: () => () => {} },
activity: { snapshot: async () => ({ epoch: "qa", revision: 1, items: [] }), onDelta: () => () => {}, onResumed: () => () => {} } };
window.feynest = bridge as unknown as typeof window.feynest;
useProjectStore.setState({ projects: [{ id: "project", name: "Fixture", path: "/fixture", worktrees: [{ id: "worktree", path: "/fixture", branch: "fixture", terminals: [
  { id: "mgr", type: "claude", title: "Manager", chatMode: true },
  { id: "worker", type: "codex", title: "Worker", customTitle: "Worker with a deliberately long descriptive name", origin: "agent", parentTerminalId: "mgr", chatMode: true },
] }] }] as never });
useTaskStore.setState({ tasks: { [task.id]: task } });
useManagerChatStore.setState({ transcripts: { mgr: { ...EMPTY_TRANSCRIPT, jobs: [
  { id: "shell", kind: "shell", name: "Watch worker branches and keep both shell controls reachable", state: "running", canStop: true, startedAt: now },
  { id: "monitor", kind: "monitor", name: "Monitor changes while reviewing tasks", state: "running", canStop: true, startedAt: now },
] }, worker: { ...EMPTY_TRANSCRIPT, running: true } } });
useAgentActivityStore.setState({
  mirror: {
    epoch: "qa-epoch",
    revision: 1,
    byId: {
      worker: {
        terminalId: "worker",
        workdeskId: "qa",
        mode: "chat",
        turn: { seq: 1, state: "active", startedAt: Date.now() },
        work: { state: "none" },
        confidence: "full",
        updatedAt: Date.now(),
      },
    },
  },
  unconfirmed: false,
});

function Fixture() {
  const [mode, setMode] = useState("dock");
  const [key, setKey] = useState(0);
  const [value, setValue] = useState("");
  const [showQuestion, setShowQuestion] = useState(true);
  const { tray, asks, front, names, types } = useDockAsks("mgr");
  qa.qa = { calls, reset(mode, theme) { setMode(mode); setKey(x => x + 1); setShowQuestion(true); useAskStore.getState().setView("mgr", "auto"); useJobBarUi.getState().setOpen("mgr", true); document.documentElement.dataset.theme = theme; } };
  const width = mode === "full" ? 900 : mode === "narrow" || mode === "narrow-float" ? 320 : 430;
  const height = mode === "float" || mode === "narrow-float" ? 430 : mode === "session" ? 560 : 760;
  return <main data-chat-body="" data-testid="chat" style={{ position: "fixed", right: 20, bottom: 20, width, height, display: "flex", flexDirection: "column", background: "var(--bg)", border: "1px solid var(--border)", padding: 12, borderRadius: 20 }}>
    <h1 style={{ fontSize: 14, padding: "8px 4px" }}>Composer tray · {mode}</h1>
    <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 12, color: "var(--text-secondary)" }}>Conversation stays reachable.<p>Tasks, questions and jobs share one scroll area above the message box.</p></div>
    <ComposerBox value={value} onChange={setValue} onSubmit={() => calls.push(["message", value])} placeholder="Message the manager" attachments={attachments} canSend={!!value} behind={<>
      {showQuestion ? (
        <QuestionForm key={key} pending={{ requestId: "questions", questions }} agentName="Claude" onSkip={() => calls.push(["skip"])} onSubmit={answers => { calls.push(["answers", answers]); setShowQuestion(false); }} />
      ) : (
        <NeedsYou terminalId="mgr" agent="claude" asks={asks} front={front} names={names} types={types} typing={false} scrolledUp={false} onOpenActivityFold={() => useJobBarUi.getState().setOpen("mgr", false)} />
      )}
      <Activity terminalId="mgr" agent="claude" tray={tray} asks={asks} askOpen={false} interruptsOnSendNow={false} onSendNow={() => {}} onJumpToAsk={(askKey) => { useAskStore.getState().read("mgr", askKey); useAskStore.getState().setView("mgr", "open"); }} />
    </>} />
    <output data-testid="long-answer" hidden>{text}</output>
  </main>;
}
useJobBarUi.getState().setOpen("mgr", true);
createRoot(document.getElementById("root")!).render(<Fixture />);
