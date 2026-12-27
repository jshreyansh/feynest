# Telling the manager when a task comes back

T-41. Seen 2 Dec 2026 (T-39) and again 4 Dec: a worker finished, or stopped to
wait for the user, and the manager that handed out the task was never told.
The user had to point it out, once after about 30 minutes.

There were two bugs:

- **A. Nothing pushed.** `TaskRunner.agentFinish` saved the task and told only
  the window (`tasks:event`) and the person (`attention.observeTask`).
  `wait_for_nodes` and node-events only answer when asked. A manager that had
  ended its turn was never woken.
- **B. Workers couldn't reach a manager running as a chat.** The manager
  usually runs as a manager chat (`electron/manager-chat/chat-engine.ts`),
  which has no PTY. Task briefs reached it, because main's `send` checks
  `chatEngine.isRunning` first. Wire delivery (`deliverAlongWire`,
  `deliverForTask`, and the `ptyId` checks in `wire-message.ts`) assumed a
  PTY, so `send_to_connected`, `ask` and `hand_off` to a chat failed with
  "<name> isn't running". So did the answer to a chat that had asked.

## How other systems do it

- **Claude Code background tasks and subagents.** When a background command
  or subagent ends, a notification goes into the parent's conversation. If the
  parent is mid-turn, it waits for that turn to end. If the parent is idle,
  it starts a turn: "re-invokes you when it exits". The parent never polls.
  The notification is short and says where the output is.
- **Codex.** Its app-server takes input during a running turn: `turn/steer`
  adds it to the turn, and its own app uses this. Otherwise `turn/start` begins
  a new turn. Our Codex driver already does both (`drivers.ts`, `startTurn`).
- **OpenCode (ACP).** One prompt runs at a time per session. Our ACP driver
  queues what arrives while a prompt runs and sends it when that prompt ends
  (`drivers.ts`, `send`). OpenCode's subagent (task) tool returns the child's
  result inside the parent's turn, so there is nothing to push for those.
- **Erlang/OTP supervisors and monitors.** A process that monitors another
  gets a `{'DOWN', Ref, process, Pid, Reason}` message in its mailbox when that
  process ends, for any reason, including crashes. Messages wait in the
  mailbox until the receiver gets to them. The child doesn't have to remember
  to report: the runtime reports for it, and failure is reported like
  success.
- **Akka actors.** `context.watch(child)` delivers a `Terminated` message.
  Plain sends are at-most-once. At-least-once delivery means keeping unsent
  messages durable and retrying them, and the receiver de-duplicates by a
  delivery id.
- **Transactional outbox and idempotency keys.** The event is written in the
  same step as the state change, and a relay delivers it later and retries.
  Each event carries a key, so delivering it twice has no further effect.

What we take from these:

1. **Push to a mailbox; don't make the coordinator poll** (Claude Code,
   Erlang). The runtime notices the change, not the worker.
2. **Queue while busy, wake when idle.** Each chat driver already does this,
   and the PTY wire mailbox types messages in when the turn ends.
3. **Report failure like success** (Erlang `DOWN`): a try whose terminal
   closed or that failed is news too. T-41's own first try was one.
4. **Durable and idempotent** (outbox, Akka at-least-once): keep pending
   notices on disk, retry them, and de-duplicate by key.
5. **Short, with a pointer to the detail** (Claude Code): one line per task,
   ending with `get_task T-n`.

## The design

`electron/manager-notices.ts`, wired in `electron/main.ts`.

**Source of events.** Every saved task change (`taskStore` `changed`, which
fires right after the save) goes through `noticesOf(before, after)`, a pure
function. The runner doesn't have to remember to call it. It produces:

| Event | When | Line |
|---|---|---|
| `done` | its worker closes the task as Done, with nothing for the user to check | `T-n “…” is Done: <worker> finished it. get_task T-n for the report.` |
| `check` | finished, waits for the user to check it | `… finished and is in Needs you: the user checks it (why). get_task …` |
| `decide` / `approve` | the worker asked the user | `… <worker> asked the user to decide: “question”. It's in Needs you.` |
| `stuck` | ended without a report, quiet too long, out of usage, failed, terminal closed, never got the brief, interrupted | `… <worker> is stuck: Its terminal closed. It's in Needs you; get_task …` |
Command permission waits (`allow`) remain in the worker/task Needs you UI and
`wait_for_nodes`, but do not send a manager-chat prompt (T-94). Each new command
previously created another prompt and interrupted the manager repeatedly.

The user accepting a task ("Looks good") is silent too (T-142). The manager was
already told when the task came to Needs you (`check`), and accepting it is only
a sign-off, so a second message cost a whole manager turn for nothing. Whatever
follows a task (`then` links, episode memory) runs off the task store's
`changed` event, not this message. A `done` notice for an accepted task that an
older version left queued is dropped, not sent.

Every way into Needs you is a new request on the task, so "moves to Needs you"
means "a request appeared". Requests asked by the recipient itself are skipped.

**Who gets it.** Whoever handed out the try:

- Each try now keeps `by`: who handed it out (`shared/task.ts`, `Try.by`). A
  manager's `hand_over_task` records `terminal:<manager>`. The board records
  `user`, which gets no message: the manager didn't hand it out.
- If an agent takes a task itself, the try is its own, and nobody is told.
  The exception is an agent that another agent opened (`origin: "agent"`,
  `parentTerminalId`), such as a worker a manager spawned and told to take
  T-n. That try records the opener as its hander, because the opener is the
  one waiting. This was the T-66 case, where the worker "took it".
- Tries saved before `by` existed fall back to the history line written at the
  same moment ("handed … to X" by `terminal:<id>`): `T.handedBy`.
- If the hander is gone (closed, or the role moved and the old manager was
  closed), the notice goes to the workdesk's manager now
  (`__tcApi.workdeskManagerOf`). The role holder inherits what was handed out
  under it, as a supervisor's replacement would. If the manager now is the
  agent on that task, it already knows, and nothing is sent. If there is
  nobody, the notice waits and is retried.

**Delivery.** The same way briefs go, through `apiServer.deliverForTask(to,
text, "")`:

- **Chat**: `chatEngine.send`. Claude's stream-json and OpenCode run it after
  the current turn, and Codex steers it into the current turn. An idle chat
  starts a turn, so the manager is woken.
- **PTY**: the wire mailbox, which types it in when the agent's turn ends.

There is no tag, so the runner reads it as being about none of the manager's
own tasks (`spokenTo`). The text starts with `[Feynest]` so it isn't mistaken
for the user's words.

**Coalescing and staleness.** Notices wait `COALESCE_MS` (4 s). Everything due
for one terminal goes as one message: a single line, or a short list. Just
before sending, each notice is checked again. A notice whose request is gone
(a permission already given, a question withdrawn) or whose Done was reopened
or was the user's own acceptance is dropped. This stops a permission prompt that comes and goes from producing
a message.

**Durability and de-duplication.** Pending notices and the keys already sent
are kept in `~/.feynest/manager-notices.json`, so they survive a restart, and
`start()` sends anything left over. The key is
`<workdesk>/<task>|<kind>|<request id or close time>`. The same transition
observed twice, before or after a restart, is never told twice. A failed
delivery (for example a chat that is compacting) is retried every
`RETRY_MS` (30 s) and given up after 24 h. The last 2,000 sent keys are
kept.

**Known gap.** The task file and the outbox file are written one after the
other, not in one transaction. If the app dies between the two writes, that
one notice is lost; the task itself is saved and shows on the board.

## Bug B: wires to a chat

- `ApiServerDeps.chat` (`running`, `send`, `steers`) is supplied by main from
  `chatEngine`.
- `wiresOf` marks a terminal end that has no PTY but has a running chat as
  `chat: true`. `wire-message.ts` checks `takesMessages(end)`, meaning a PTY
  or a chat, where it used to check `ptyId != null`.
- `deliverAlongWire` and `deliverForTask` send into the chat when the target
  is one, and record the prompt as for a typed one.
- **`ask` to a chat.** The answer is the final reply of the turn that takes
  the question:
  - Idle chat, or one that steers (Codex): the ask starts now.
  - Busy Claude or OpenCode chat: the question runs as the next turn, so the
    ask starts when the current turn ends (`chatAsksWaiting`). Otherwise the
    current turn's reply would be read as the answer.
- Answers to a chat that asked, and anything typed back to a sender
  (`typeIntoTerminal`), reach a chat too.

## Tests

- `tests/manager-notices.test.ts`, with a real `TaskStore` and `TaskRunner`,
  covers:
  - the manager hands out, the worker finishes, the manager gets one message;
  - check, decide, and stuck (terminal closed);
  - no message when the user handed it out or the agent took it itself;
  - a worker the manager opened takes it itself: the manager is told;
  - stale permissions dropped, and the same change seen twice told once;
  - a burst comes as one message;
  - the hander gone: the manager now is told, or the notice waits;
  - retry after a failed delivery;
  - a restart keeps pending notices and doesn't repeat sent ones;
  - legacy tries resolved from history;
  - give-up after 24 h;
  - accepted after check: the check is told, the acceptance isn't;
  - an acceptance queued by an older version is dropped.
- `tests/wake-outbox.test.ts` covers the same drop for wakes saved in the shared
  outbox, and for old notices moved into it.
- `tests/api-server-chat-delivery.test.ts` runs a real `ApiServer` with a
  stubbed chat. It covers wire and task delivery into a chat, a busy chat
  reported as queued, a compacting chat refused with a reason, and when an
  `ask` starts for an idle, busy, or steering chat.
- `tests/wire-message.test.ts` covers `send_to_connected`, `ask` and
  `hand_off` reaching a chat end, and a stopped chat still reported as not
  running.
- `eval/manager-notices/e2e.mjs` runs an isolated app from this checkout with
  a manager in chat mode. It checks:
  - one notice per task;
  - no duplicate notices;
  - wire delivery to the chat;
  - a pending notice delivered once after a restart.

  Only the `claude` binary is stubbed. Results are in
  `eval/manager-notices/RESULTS.md`.
