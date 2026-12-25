export type TelemetryProvider = "claude" | "codex" | "kimi" | "wuu" | "opencode" | "antigravity" | "unknown";

export type TelemetrySource =
  | "session"
  | "pty"
  | "process"
  | "worktree"
  | "contract"
  | "system";

export type TelemetryTurnState =
  | "unknown"
  | "thinking"
  | "in_turn"
  | "tool_running"
  | "tool_pending"
  | "turn_complete"
  | "turn_aborted"
  | "awaiting_input";

export type SessionAttachConfidence = "strong" | "medium" | "weak" | "none";

export type TelemetryDerivedStatus =
  | "idle"
  | "starting"
  | "progressing"
  | "awaiting_contract"
  | "stall_candidate"
  | "error"
  | "exited";

export type TelemetryTaskStatus = "running" | "idle" | "unknown";
export type TelemetryTaskStatusSource =
  | "active_tool_calls"
  | "turn_state"
  | "session_heartbeat"
  | "none";

export interface TelemetryProcessInfo {
  pid: number;
  command: string;
  cli_type?: string | null;
}

export interface TelemetryEvent {
  id: string;
  at: string;
  terminal_id: string;
  workflow_id?: string;
  assignment_id?: string;
  source: TelemetrySource;
  kind: string;
  data: Record<string, unknown>;
}

export interface NormalizedSessionTelemetryEvent {
  at?: string;
  event_type: string;
  event_subtype?: string;
  role?: string;
  tool_name?: string;
  call_id?: string;
  lifecycle?: "start" | "end";
  token_total?: number;
  /**
   * How much context the agent's last model call read (T-16): a number from
   * the provider's own accounting, null when compaction made the last one
   * stale. Absent means this line says nothing about it.
   */
  context_tokens?: number | null;
  turn_state?: TelemetryTurnState;
  meaningful_progress?: boolean;
  raw_ref?: string;
  /** The turn ended because of this error (a rejected model, a usage limit). */
  error?: string;
  /** For `session_title`: the agent's own name for the session. */
  title?: string;
  /**
   * For `user_message`, where no hook reports the prompt (OpenCode): the
   * words typed, for the record.
   */
  prompt_text?: string;
}

export interface TerminalTelemetrySnapshot {
  terminal_id: string;
  worktree_path: string;
  provider: TelemetryProvider;
  workflow_id?: string;
  assignment_id?: string;
  repo_path?: string;
  session_attached: boolean;
  session_attach_confidence: SessionAttachConfidence;
  session_id?: string;
  session_file?: string;
  last_session_event_at?: string;
  last_session_event_kind?: string;
  turn_state: TelemetryTurnState;
  turn_started_at?: string;
  /** Which turn it's on or last had (electron/turn-clock.ts): +1 on each real start, never back. */
  turn_seq?: number;
  /** When that turn began and ended (ms). Unlike `turn_started_at`, the start outlasts the turn. */
  turn_began_at?: number;
  turn_ended_at?: number;
  /** Its terminal's process runs. An agent in a chat has none: ask `isLive` (shared/agent-activity.ts). */
  pty_alive: boolean;
  /** Its chat's agent runs (electron/manager-chat/chat-engine.ts). */
  chat_alive?: boolean;
  /**
   * Between two processes (terminal to chat, back, or restarting): it hasn't
   * closed, and what's on its way to it waits for the next one.
   */
  moving?: boolean;
  // PID of the PTY's direct child (the login shell). Populated asynchronously
  // after the renderer spawns the PTY, so it may be null for a short window
  // after terminalCreate. Stable once set for the lifetime of the shell.
  shell_pid: number | null;
  exit_code?: number;
  last_output_at?: string;
  last_input_at?: string;
  process_snapshot_at?: string;
  descendant_processes: TelemetryProcessInfo[];
  foreground_tool?: string;
  /** The latest tool call's command or file, as hooks gave it: what an approval is for. */
  foreground_tool_detail?: string;
  active_tool_calls: number;
  pending_tool_use_at?: string;
  last_tool_event_at?: string;
  task_status?: TelemetryTaskStatus;
  task_status_source?: TelemetryTaskStatusSource;
  git_activity_at?: string;
  worktree_activity_at?: string;
  contract_activity_at?: string;
  result_exists: boolean;
  result_valid?: boolean;
  last_meaningful_progress_at?: string;
  last_hook_error?: string;
  last_hook_error_details?: string;
  /**
   * A failure the agent printed in its terminal (T-107 step 3,
   * shared/terminal-failure.ts): for agents with no hook that reports one.
   * Gone once the person sends something or a new turn starts.
   */
  output_failure?: { kind: "signed_out" | "model_unavailable" | "out_of_quota" | "server_or_network"; line: string; at: string };
  /** The start of what the agent said as its last turn ended. Gone when the next one starts. */
  last_reply?: string;
  first_user_prompt?: string;
  /**
   * The agent's own name for its session (T-87): Claude's ai-title or
   * /rename, OpenCode's title, a Codex thread name that isn't just its
   * first message. Absent until the agent names it; never made up here.
   */
  session_title?: string;
  /** Context the last model call read, from the session file; absent when unknown (never guessed). */
  context_tokens?: number;
  context_tokens_at?: string;
  derived_status: TelemetryDerivedStatus;
}

export interface WorkflowTelemetrySnapshot {
  workflow_id: string;
  repo_path: string;
  workflow_status: string;
  current_assignment_id?: string;
  terminal_id?: string | null;
  terminal: TerminalTelemetrySnapshot | null;
  contract: {
    result_exists: boolean;
    result_valid?: boolean;
    contract_activity_at?: string;
  };
  last_meaningful_progress_at?: string;
  retry_budget: {
    used: number;
    max: number;
    remaining: number;
  };
  timeout_budget: {
    minutes: number;
    started_at?: string;
    deadline_at?: string;
    remaining_ms?: number;
  };
  advisory_status: TelemetryDerivedStatus | "unavailable";
}

export interface TelemetryEventPage {
  events: TelemetryEvent[];
  next_cursor?: string;
}
