# Agent context and token efficiency

Feynest adds coordination to native agents. It must not turn display history into
model context, replay full worker logs into managers, or treat cached input as
fresh input or as account allowance.

## Existing boundaries

`shared/memory.ts` builds launch briefings. `shared/agent-adapters.ts` delivers
them using each agent's native instruction mechanism, or MCP server instructions
when native injection is unavailable. Both terminal and chat launches use this
path. Native CLI memory and repository instructions remain owned by the CLI.

Worker launches defer Feynest fact/reference bodies to `recall`; titles and lookup
references stay available. Preferences, decisions, how-tos, handover and native
memory retain the existing briefing treatment and budget. This is progressive
retrieval, not deletion of task requirements. `shared/task.ts` retains the full
assignment, checks, permissions and decisions; other parts may be abbreviated,
and `get_task` retains the full record. The manager briefing recommends direct
work for small tasks and bounded delegation with concise reports.

`FEYNEST_MEMORY_DELIVERED` prevents the MCP server repeating memory guidance that
already reached the agent through native instructions. Codex's MCP environment
is filtered: both this marker and the fallback memory file must be forwarded
explicitly through its MCP configuration. Its user's developer instructions are
never replaced. Terminal credentials are still forwarded without appearing in
arguments.

## Native context operations

The existing `ChatDriver` has an optional `compact()` operation. Drivers advertise
`context_controls` from their native protocol; the engine and renderer do not
infer support merely from a terminal label. Claude advertises commands in its
initialization; ACP advertises available commands. Codex uses its native
`thread/compact/start` operation and withdraws support on an unknown-method
response. Future drivers can omit compaction and keep ordinary chat working.

`window.feynest.chat.compact(terminalId)` reaches narrowly validated main-process
handlers in `electron/manager-chat/context-ipc.ts`. It cannot accept arbitrary
commands or paths. Only the app's own window may invoke these operations.

The engine serializes compaction against turns, approvals, questions and running
jobs. It records progress, completion, failure and interruption. A successful
ordinary reply is not proof of compaction: a native boundary must confirm it.
Explicit compaction turns are housekeeping and do not synthesize a task Stop
hook or completion. Native compaction within a normal task turn remains part
of that task turn.

The default policy is automatic reduction after 300,000 reported context tokens,
only between successful turns. A per-chat setting offers Suggest only or an
alternate threshold. It persists alongside existing chat settings. Automatic
attempts require fresh context, no exhausted account limit, a five-minute
cooldown and at least 50,000 tokens of growth since the post-compaction reading.
A failure suppresses automatic retries for that driver session. Manual requests
remain available where supported. This threshold is a conservative first policy,
not a claim of an optimal threshold for every model or account.

UI history remains readable. Context readings become stale on compaction,
process exit or model change, until the provider reports a new one. Child-session
context/compaction notifications must not overwrite parent context. Engine
control state is bounded and updated incrementally rather than rebuilding the
full displayed transcript for every send or completed turn.

## Session size warnings (T-16)

Every model call re-reads the whole context, so a large session spends usage
on every step. `shared/context-size.ts` holds the levels: a quiet chip from
200,000 tokens, a stronger one from 400,000. The size is only ever the
provider's own accounting of its last call; when there is none (or it reads
zero right after compaction) it is unknown and nothing is shown.

- Chats use the engine's existing context reading.
- Terminal tiles use telemetry, which already tails the session file it links
  to each terminal (`electron/session-watcher.ts` parses each line): Claude's
  last main-thread assistant `usage` (input + cache reads + cache writes;
  sidechains are ignored), Codex's last `token_count.info.last_token_usage.input_tokens`,
  OpenCode's finished-step `tokens` (input + cache read + write). Compaction
  markers clear the reading. It lands on `TerminalTelemetrySnapshot.context_tokens`.
- The chip shows on the canvas tile header, the tab's top line and the chat
  composer. It offers Compact now and Start fresh (the manager: a new manager
  of the same agent, which starts from the handover note; a worker: a new
  agent in its folder with a short follow-up).
- Compact now in a terminal goes through `window.feynest.composer.compactAgent`
  → `terminal:compact-agent`, which types the fixed `/compact` through the
  composer submit path only when: the PTY belongs to that terminal; the
  agent is Claude or Codex; the agent process is live (the PTY's own process
  or under it, checked from `ps` at that moment); its turn is complete or
  aborted with no tool running; nothing typed there is unsent; and no
  earlier `/compact` is still waiting for its boundary (Claude's `/compact`
  does not change the turn state; five-minute limit).

The workdesk manager's chat defaults to automatic compaction from 150,000
(`MANAGER_CONTEXT_POLICY`); other chats keep 300,000. A per-chat setting still
wins. When the manager role moves, chats without their own setting take the
new default.

The usage view lists the day's heaviest sessions: all input their calls read,
the part read from cache, calls and the largest single context.

## Native automatic compaction in terminal tiles

`agentAutoCompactAt` is a persisted preference for newly started or restarted
Claude and Codex terminal tiles. It defaults to 250,000; offered targets are
200k, 250k, 300k and 400k. `null` (Agent default) adds no override. It does
not disable the CLI's own compaction or change an already running process.
Chats retain their separate context policy described above; OpenCode and
agents typed manually into a shell keep their native defaults.

The renderer sends the choice through the typed `window.feynest.terminal.create`
API. Main validates the choice and the calling window/frame, then uses
`electron/auto-compact-launch.ts` to inspect existing provider settings. Explicit
environment settings, compaction arguments and settings files take priority;
ancestor project settings are checked too. A matching setting in any scanned
Codex profile conservatively preserves that config. If inspection fails (including malformed Claude JSON), Feynest skips its optional
override for that launch and shows a warning naming the file. Native agent
settings still apply, and the debug log records the reason.

`shared/auto-compact.ts` adds Claude's `CLAUDE_CODE_AUTO_COMPACT_WINDOW` or
Codex's global `-c model_auto_compact_token_limit=...` before its command,
including `resume`. The CLIs decide when to compact during their own work;
Feynest does not inject `/compact` into a busy terminal. Claude reserves a
summary buffer inside its window (33k in the tested 2.1.332 build), so the
target is not an exact trigger. Model limits may also cause earlier compaction.
See [Claude's window rules](https://code.claude.com/docs/en/model-config#context-window-and-auto-compaction)
and [Codex's configuration contract](https://github.com/openai/codex/blob/main/codex-rs/config/src/config_toml.rs).

Compaction itself consumes tokens and may lose detail. A smaller context is
not proof of lower billed cost or subscription usage: cache behavior, future
turn count, and task correctness must be measured. Short startup probes only
measure that workload's overhead, not long-session compaction savings.

## Usage is a different measurement

`shared/chat-usage.ts` normalizes native consumption into stable readings.
Claude's cached reads/writes are additional to its uncached input; Codex's
cached reads are already included in input. Repeated native snapshots replace
readings by identity rather than adding them. Native child messages are not
attributed to the main chat. Absent or malformed accounting remains unknown.

The UI distinguishes context occupancy, reported token consumption and provider
account limits. Its consumption view is not an exhaustive billing statement:
child and compaction work may be additional. ACP usage availability and scope
vary by version. A missing breakdown is not displayed as zero cached usage.

## Verification and evidence

- `pnpm test`: full regression suite, including context lifecycle, IPC validation,
  native command dispatch, task housekeeping, cooldown/growth, saved settings,
  worker memory selection and Codex MCP environment forwarding.
- `pnpm typecheck`: renderer/main/preload contract consistency.
- `pnpm test:context-e2e`: isolated Electron process, actual preload and IPC,
  production engine/drivers and composer controls, native-protocol fixture.
  Checks manual compaction, a fresh automatic compaction, renderer reload,
  setting persistence, invalid settings, light/dark and narrow layout. No coding
  model requests are used by this harness; state lives in a temporary folder.

Measured 30 Nov 2026 against existing workdesk notes, the worker launch text
(memory briefing plus MCP instructions) fell from 8,131 to 6,717 characters for
Claude (17%) and 11,112 to 9,664 for Codex/OpenCode (13%). These are text sizes,
not measured total model-token or subscription savings. Deferred notes can be
retrieved later when needed.

Installed CLI checks: Claude 2.1.332, Codex 0.172.0 and OpenCode 2.1.4 negotiated
compaction support. Empty-session probes exercised native failure paths without
recorded model usage; they do not establish successful large-session reduction.
A successful live large-session compaction and matched direct-CLI coding-task
benchmark remain separate validation from fixture-based UI/protocol tests.

## Sources of the design

The integration is implemented within Feynest's existing layers. Patterns checked:

- [T3 Claude adapter](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts)
  and [Codex adapter](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts):
  shared operation, provider-native dispatch, explicit lifecycle.
- [T3 usage normalization](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/ClaudeTurnTokenUsage.ts)
  and [handoff budgets](https://github.com/pingdotgg/t3code/blob/main/packages/provider-core/src/server/handoffBudget.ts):
  measurement scope, unknown/partial values and bounded handoffs.
- [Conductor instructions](https://www.conductor.build/docs/reference/agent-behavior):
  durable conventions versus action-specific instructions.
- [OpenCode ACP](https://opencode.ai/docs/cli/acp/): command advertisement,
  compaction notifications, end-turn usage and child-session metadata.
