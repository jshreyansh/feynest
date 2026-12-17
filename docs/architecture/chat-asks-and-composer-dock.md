# Chat questions and the composer dock (T-114, part 1)

Status: proposal from the read-only audit, 17 Dec 2026, second pass. Nothing here is
built yet. Section 5 is the contract the backend and UI parts share. Section 8 lists
what the user still has to decide.
Read against 0.53.0 (`382f7954`) and agy 1.6.0. Line numbers are from that commit.

"Ask" below means anything that waits for the person: a chat question, an
approval, a canvas ask, or a task's question or approval.

## 1. Why the answered questionnaire comes back

Without a form capability, agy ends the turn when it asks, and takes the next
`session/prompt` as the answer. Recorded from a real agy session (times in ms):

| Time | agy | Feynest |
|---|---|---|
| 8154 | `tool_call` `ask_question`, `in_progress` | opens the card |
| 8156 | `end_turn` | `acpTurnEnded` clears `state.tools` |
| 10156 | gets the answer as a prompt | settles the card; `prompt()` clears `asyncQuestions` |
| 10158 | `tool_call_update` for the same call, `in_progress` | no longer knows the call, so opens the card **again** |
| 10159 | same call, `completed` | card stays open |

Replaying that recording through `parseAcpUpdate` and `reduceChat` leaves one
card open and two tool cards for one call. `completed` alone would also do it.

The second answer then waits in the driver's `queued` list and goes out when the
turn ends. If agy has asked something new by then, the old answer is taken as
the answer to the new question. This happened in the reported session: agy's log
shows step 78 answered at 22:43:16 with the first questionnaire's answers.

**Reload does it too.** `session/load` replays an answered `ask_question` as
`completed`. If no user message follows it in the history, the card is open again
after a restart, and answering it sends a stray message. A question cut off by a
restart is replayed as `failed` and also reopens.

Not confirmed: the "sent again 25 minutes later" report. A queued second answer
would explain it, but I didn't find that event in the recordings.

## 2. Use agy's form protocol

Declaring `elicitation: { form: {} }` in `clientCapabilities` makes agy ask with a
request, `elicitation/create`, and keep the turn open until it is answered. Tested
against agy 1.6.0:

| Case | Without the capability (today) | With it |
|---|---|---|
| Two questions answered | each gets the whole reply text (`A1` = `A2`) | `A1: Red`, `A2: Small` |
| Only one answered | part of the text | `A1: Blue`, `A2: User Skipped` |
| Own words (`q1_other`) | part of the text | `A1: Teal please` |
| Several picks plus own words | part of the text | `A2: Cheese, Basil, and chili` |
| Skip | nothing sent; **the next message becomes the answer** | `decline` or `cancel` gives `User Skipped`, and the turn carries on |
| Stop | call `failed`; the next message is a normal one | call `failed`, turn `cancelled` |
| Another prompt while open | **taken as the answer** | refused with -32603; the question stays open |
| We answer the form with an error | – | agy falls back to chat: writes the questions as text, ends the turn |
| App restarts while open | agy cancels it; the next message is a normal one | replayed as `failed` |

### One path for forms and fallback

The fallback can follow an `elicitation/create` (the error case above), so "was it ever
paired with a form?" is the wrong test. Use "is the call still unfinished when the turn
ends?" instead:

1. `ask_question` `tool_call` or update: draw the thread card and remember the call.
   Never open an ask from it, with or without the capability.
2. `elicitation/create`: open the ask, id `acp-q-<toolCallId>`, not `afterTurn`.
3. Turn ends with `success` and the call is neither `completed` nor `failed`: emit
   `question_request` with the **same id** and `afterTurn: true`, **before** `turn_ended`.
   If the form was already open, the same card changes to a fallback question and
   keeps its draft. The reducer must merge `afterTurn` into an open ask. Today it
   ignores a repeat, and `turn_ended` would then drop the card.
4. Turn ends any other way: settle as `cancelled`.
5. Any later update for that call only finishes the thread card.
6. During `session/load` replay, nothing opens.

Older agy versions take steps 1 and 3, so there is no version check.

**Skipping a fallback question** must send a short reply ("Skipped."), because silence
leaves agy waiting and it takes the next message as the answer. Don't use
`session/cancel` for this: it does free the next message, but agy logs it with
`kill_background_tasks=true`, so it may stop the agent's background work too.
The short reply itself hasn't been tested.

### Other work in the driver

- Handle `elicitation/create` through `onAgentMessage`, for Antigravity only. Today it
  would be refused with -32601, which triggers the fallback.
- Build the questions from the form's own schema. Fold `qN_other` into question `qN` as
  `allowOther`; the shared `elicitationQuestions` would show it as a separate question.
  Strip "(recommended)" as `acpQuestions` does.
- Send option values (`"1"`), matched by position, since two options can share a label.
- Don't prefix "The agent has 2 questions." to the first one.
- Drop the chat text agy writes for a fallback ("- [1] Red"), because the card shows it.
  Match it by the first question's text, not by position.

## 3. One rule for every agent: an ask settles once

Keep an ask ledger in `ChatEngine`: `open → settled (answered | skipped | cancelled | expired)`.

- Key: terminal, **agent run** and request id. Codex and ACP permission ids are
  per-process counters (`codex-0`, `acp-1`), so they repeat after a restart. A ledger
  without the run would block a real question.
- Within a run, a settled id never reopens, whatever the driver emits. This belongs in
  the engine, before the event is recorded, so a driver mistake can't reach the
  screen, the notch, the task or a reloaded window.
- The first answer wins. Every later one gets `already_settled`.
- An answer goes only to the request it was written for. It never enters `queued`.
- A settle event closes the ask by id, whichever kind it names. Codex reports every
  request it resolves itself as `approval_settled`, questions included.

### Fixes by place

| Place | Problem | Fix |
|---|---|---|
| `chat-stream-acp.ts` 277, 437 | late update reopens the card | remember calls across turns; a tool update never opens an ask, only the form or the end of the turn does (section 2); replay opens nothing |
| `acp-driver.ts` 578 | unknown id returns silently; answer can queue | return a result; never queue an answer |
| `acp-driver.ts` fallback path | any prompt answers an open question; Skip leaves it open | hold automatic messages; Skip sends a reply |
| `acp-driver.ts` 284 | `prompt()` forgets open questions | keep them in the remembered calls |
| `drivers.ts` 298 (Claude) | a second answer writes a second response | ignore when nothing is pending |
| Claude stream | cancelled requests aren't handled (no code for them found) | settle the card as cancelled |
| `chat-history.ts` (Codex) | an unanswered async question is lost on restart | restore it when no later user message exists |
| `main.ts` 1191 | `turn_ended` clears the task's "needs you" even for an `afterTurn` question | keep it while an ask is open |
| `shared/task.ts` `signal()` | that try is then nudged, and the nudge can answer the question | no nudge while an ask is open |
| `wake-outbox.ts` | wakes go out during an open `afterTurn` question | hold them |
| `longRunningModel.ts` `shouldSendQueued` | same, for queued messages | hold them |
| `main.ts` 4968 | over-long answers are dropped silently | return `invalid`; show it on the card and keep the text |
| `notch-aggregator.ts` 668 | reports success even if the answer was ignored | pass the result on |

Automatic messages already answering questions is real, not theoretical: session
`2455380d`, step 36, has a Feynest "Task T-104" message recorded as the answer.

OpenCode shares the ACP driver, so the ledger covers it. I didn't record an
OpenCode question.

### The answered card in the thread

One call must give one card, with the answers in it.

- **Two cards today:** `acpTurnEnded` forgets the call, so the late update draws it again
  in a new message. Remembering the call fixes this. `tool_result` already finds its
  card in older messages (`updateToolCall`).
- **`askedModel.ts`:** add `"ask_question"` to `ASKED_TOOLS`, with `acpQuestions(args)` for
  the questions. Their ids (`q1`…) match the form's.
- **Answers:** agy's `completed` update carries none, so the driver writes them. It emits
  `tool_result` with the shape Codex uses, `{"answers":{"q1":{"answers":["Red"]}}}`, so
  `codexAnswers` reads both. Skipped is `{"answers":{}}`. agy's own late `completed`
  must not overwrite it with an empty result.
- **Waiting:** `acpTurnEnded` must not give an open ask an empty result. The card reads
  "Waiting" while an open ask has its `toolCallId`.
- **No second bubble:** a fallback or Codex async answer is also sent as a message. Mark
  that `user_message` with `answersAsk`. The turn starts as usual and the thread
  draws only the card.
- **After a restart:** agy replays the questions without the answers, and today's card
  would wrongly say "Not answered". Keep agy's settled answers in a small bounded file
  in the main process, by session id and tool call id, and fill them in on replay.
  With no record, say "Answered" and show no text.

## 4. The dock

Today the stack is written twice (`SessionChat.tsx` 190–216 and
`WorkspaceManagerPill.tsx` 1508–1540): task tray, queued messages, canvas asks,
approvals, question. Each shows its own first item, with no shared order.

Replace it with one `ComposerDock`, used by both:

```
┌──────────────────────────────────────────────┐
│ Antigravity 9 · T-114      ‹ 1 of 4 ▾ ›   –  │  Needs you: one ask at a time
│ Which shell direction fits?                  │
│ ○ Hybrid   ○ Native   ○ Something else…      │
│ Skip                                  Review │
├──────────────────────────────────────────────┤
│ Next: also check the dark theme   +1  ✎ ✕ ↑  │  Queued: one line
├──────────────────────────────────────────────┤
│ 2 tasks · 3 agents · 1 shell               ⌃ │  Activity: one quiet line
├──────────────────────────────────────────────┤
│ Message…                                     │  Composer: always reachable
└──────────────────────────────────────────────┘
```

**Needs you**
- Order: asks holding an agent mid-turn first, then oldest first. A new ask only raises
  the count. It never replaces the card being read.
- `1 of 4 ▾` opens a jump list grouped by source: "This chat", then each task. Each row
  has who asks, the question's first line, and a dot if it has a draft. Arrow keys and
  Enter work. No source tabs: they don't fit a narrow pane.
- `–` folds it to one bar: `Needs you · 4 · Antigravity 9: Which shell… [Answer]`. Folding
  never skips. A new ask updates the bar's count and doesn't unfold it. Folded is
  remembered per chat until the list is empty.
- One asker's questions on one task count as one ask and go together, as on the board.
- After an answer, go to the next one. With none left the layer disappears.
- A finished task to check isn't an ask. It stays on its Activity row and isn't counted.

**Queued messages**
- No ask open: one line above Activity with the next message, `+N`, and edit, remove and
  send now. `+N` opens the list. So Enter never makes a message vanish.
- Ask open: it folds into Activity as "2 queued, waiting for your answer". The message
  just sent shows on its line for a moment before it folds.
- Activity open: the queue is a group there, and not drawn twice.

**Activity**
- One line by default, opening to tasks with their parts, agents and subagents, shells
  and monitors, and queued messages.
- A task row never draws an ask. Its "2 asks" badge moves **Needs you** to that task's
  first ask, unfolding it if needed. `TrayAsk` and the `TaskAsks` inside the tray go.
- Opening Activity folds the ask to its bar, so only one thing is tall at a time.

**Question card**
- Sending: buttons lock and the card stays until the result arrives. On failure the
  answers stay, with the reason and a way to try again.
- Drafts live in one renderer store keyed by `OpenAsk.key`, shared by every surface in
  the window, and survive closing the chat and reloading. Secret answers are never
  stored. The notch is a separate window and keeps its own draft.
- The step pills are already clickable (`tc-question-nav`). Section 8 covers the last step.

**Composer while a question is open**
- Mid-turn question: text is a normal message and queues, labelled as waiting.
- Fallback question: the next message *is* the answer, so the composer says "Replying to
  this question". Skipping it frees the composer.

**Size:** one scroll owner (`.tc-composer-sheets`), with the card's title and its
buttons outside the scrolling part. In a narrow pane Activity drops to icons and counts.

### Any chat, not just the manager's (T-115)

The dock takes a `terminalId` and works for any chat. What it reads today:

| Source | Any chat? | Gap |
|---|---|---|
| `belongsTo` (`taskTrayModel.ts`) | yes: made by, worked on by, or handed out by this chat | none |
| `workersOf` (`jobBarModel.ts`), `useTaskTray` | yes: `parentTerminalId` is this chat and `origin` is `agent` | direct workers only; only the first leaves out stashed ones |
| Chat's own asks | yes | only the first is shown |
| A worker's ask with no task | no | shows only as "waiting" on the job line |
| Canvas asks | this chat's own only | a worker's aren't included |
| Worker transcripts | only once that chat has been shown in this window | after a reload, an undisplayed worker's ask is missing |

So the dock reads:

- `useChatTree(terminalId)`: this chat and the agents it started, all the way down, with
  a loop guard. One selector replaces the two above. `holder` ("Manager") stays the only
  manager-specific input, and it is only a label.
- `useDockAsks(terminalId)`: open asks of that tree and of its tasks, as one list.
  Asks come from `openAsks()`, not transcripts, which closes the reload gap.

**T-115 must keep** writing `parentTerminalId` and `origin: "agent"` for a worker that a
user-started agent opens. The dock then needs no change. A task made in one chat and
handed out by another shows in both, as today. It is one ask, so answering it in either
closes both.

**Removing copies:** a chat ask also makes a task `allow` request for the same agent. Show
the chat ask, labelled with the task, and leave out the `allow`. An agent in a plain
terminal has only the `allow`, which offers "Open terminal".

### Each surface

| Surface | Shows |
|---|---|
| Manager Chat, SessionChat | the full dock |
| Resting pill | the same front ask, short, with the count; opens the dock for long ones |
| Board, TaskCard, TaskPage, AgentWaitCard | that task's asks through `TaskAsks`, which stays. Its `AgentAsk` switches to `OpenAsk` and the shared draft store |
| Notch | the front ask. It shows only 3 or 6 options today, so longer ones must open the app |

Task and canvas asks keep their own storage and IPC (`tasks.answer`,
`canvasRequests.answer`), which already return results. They join the dock's list, not
the chat ledger.

## 5. Shared contract

```ts
// shared/chat-events.ts
export type AskOutcome = "answered" | "skipped" | "cancelled" | "expired";

/** Approvals and questions share this: there is no separate AnswerQuestionResult. */
export type SettleAskResult =
  | { ok: true; outcome: "answered" | "skipped" }
  | { ok: false; reason: "already_settled"; outcome: AskOutcome }
  /** No such ask, or its agent isn't running. */
  | { ok: false; reason: "gone" }
  /** Refused before the agent saw it. The ask stays open. */
  | { ok: false; reason: "invalid"; problem: "too_many" | "too_long" | "malformed" }
  /** Couldn't be handed to the agent. The ask stays open. */
  | { ok: false; reason: "not_sent" };

/** An approval or question waiting in a chat, as the engine holds it. */
// (OpenAsk goes in shared/chat-transcript.ts, see below)
export type OpenAsk = {
  /** `${terminalId}:${run}:${requestId}`: for drafts and React keys. Opaque. */
  key: string;
  terminalId: string;
  requestId: string;
  /** ISO, when it was asked. */
  at: string;
  /** The agent is held mid-turn until it's answered. */
  blocking: boolean;
} & (
  | { kind: "question"; question: PendingQuestion }
  | { kind: "approval"; approval: PendingApproval }
);

// Changed events (new fields are optional, so recorded ones still read):
//  question_request: + toolCallId?: string; + ask?: AskStamp
//  approval_request: + ask?: AskStamp
//  question_settled: + outcome?: AskOutcome
//  approval_settled: + outcome?: AskOutcome
//  user_message:     + answersAsk?: string   // requestId; the thread draws no bubble
/** Added by the engine as it records the event. Drivers leave it out. */
export interface AskStamp { key: string; at: string }

// electron/manager-chat/drivers.ts: ChatDriver
answer(requestId: string, decision: ApprovalDecision, note?: string): "sent" | "gone";
answerQuestion(requestId: string, answers: ChatAnswers | null): "sent" | "gone";

// electron/manager-chat/chat-engine.ts
answer(terminalId, requestId, decision, note?): SettleAskResult;
answerQuestion(terminalId, requestId, answers): SettleAskResult;
openAsks(): OpenAsk[];

// electron/preload.ts and src/types/index.ts: window.feynest.chat
answer: (terminalId, requestId, decision, note?) => Promise<SettleAskResult>;
answerQuestion: (terminalId, requestId, answers) => Promise<SettleAskResult>;
/** Every chat's open asks, to start from. `chat:event` keeps it current. */
openAsks: () => Promise<OpenAsk[]>;

// window.feynest.notch
resolveApproval: (payload) => Promise<SettleAskResult>;
answerQuestion: (payload) => Promise<SettleAskResult>;
```

`PendingQuestion` and `PendingApproval` live in `chat-transcript.ts`, which imports
`chat-events.ts`. Put `OpenAsk` in `chat-transcript.ts` to avoid a loop.
`PendingQuestion` gains `toolCallId?`.

What each side can rely on:

- `ok: true` means the answer was handed to the agent, not that the agent has read it. A
  turn that fails afterwards shows the usual failure card.
- The settle event is recorded before the promise resolves. The UI removes the card on
  the event and uses the result only for errors.
- `already_settled` and `gone`: close the card quietly. `invalid` and `not_sent`: keep it
  and say why.
- There is no "sending" state in the engine, since settling there is immediate. The UI
  locks its buttons while the promise is open.
- The limits stay (12 questions, 20 picks, 4,000 characters, 1,000 for an id) but are
  exported from `shared/`, so the form can stop before them.
- All of it goes through `window.feynest`. `openAsks` takes no arguments and checks the
  sender like the other chat handlers.

## 6. Order of work

0. One commit with the types in section 5 and stubs behind them. Both sides branch from it.
1. Backend: remembered calls, engine ledger, results. This alone stops the reported bug.
2. Backend: hold automatic messages; task state; Claude and Codex fixes.
3. Backend: agy forms and fallback; answered-card results; saved answers.
4. UI: ask store, draft store, `useChatTree`, `useDockAsks`, as pure models with tests.
5. UI: `ComposerDock` in both chats, then the pill, task cards, notch and `askedModel.ts`.

| Backend owns | UI owns |
|---|---|
| `shared/chat-stream-*.ts`, `chat-transcript.ts`, `chat-history.ts`, `task.ts` | `src/toolbar/**`, `src/tasks/**`, `src/notch/**` |
| `electron/**` including `preload.ts` | `src/index.css`, `src/i18n/**`, `longRunningModel.ts` |
| step 0, including `src/types/index.ts` | nothing in `shared/` or `electron/` after step 0 |

## 7. Tests to write

- Replay the table in section 1: one card, one tool card, none open after the answer.
- The same with `completed` only, and with a second question asked straight after.
- `session/load` with an answered question and with a cut-off one: nothing opens.
- Answer twice, from two surfaces: one reply is sent, the second gets `already_settled`.
- Wake, nudge and queued message during an open question: all wait, then go out once.
- agy forms: two questions, one left out, own words, several picks plus own words, skip, Stop, exit.
- Fallback: a form answered with an error becomes one fallback card and keeps its draft; Skip
  sends a reply, and the message after it is not taken as the answer.
- Thread: one answered card per call, live and after a reload, with no second bubble.
- Restart: `codex-0` settled in one run doesn't block `codex-0` in the next.
- Claude: second answer, cancelled request. Codex: async question across a restart.
- Answer over the limit: the text is kept and the reason shown.
- Three tasks with asks plus a chat question: order, count, jump list, folding, drafts kept.
- A regular chat with its own worker: the worker's ask shows there and not in the manager's chat.
- Reload with a worker's chat never shown: its ask is still listed.
- Live app: narrow and wide, dark and light, composer reachable with a long question.

`tests/antigravity-chat-driver.test.ts` 477–505 checks only the first answer. It
never ends the turn or sends the late update, which is why it missed this.

## 8. For the user to decide

1. **Last step of several questions.** Send straight from the last question, with the step
   pills to go back (recommended), or keep the separate Review step. If any question is
   unanswered, the button says "Send 2 of 3". Review exists today and may have been wanted.
2. **A question arrives while you're typing or reading back.** Show the folded bar until you
   open it (recommended), or always open the full card. With an empty composer at the
   bottom of the chat, the full card opens either way.
3. **You type a message while a mid-turn question is open.** Keep it as a separate message that
   waits for your answer (recommended), or treat it as your answer.

Not worth asking: Activity starts closed, and queued messages keep their own line.

## 9. Not checked

- Nothing was run in the Feynest app, and no test suites or typecheck were run.
- A form left open longer than 8 minutes. At 8 minutes the answer still worked.
- Two unfinished `ask_question` calls in one turn on the fallback path.
- When agy falls back without an error from us, and how older versions behave.
- A recorded Codex restart. The repeating ids come from reading the code.
- The layout is a proposal. It hasn't been prototyped or seen by the user.
