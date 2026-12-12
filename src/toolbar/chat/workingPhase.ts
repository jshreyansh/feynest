import type { ChatPart, ChatTranscript } from "../../../shared/chat-transcript";
import { waitsOnYou } from "./workingModel";

/**
 * What the agent is doing right now, read from the turn Feynest already has
 * on screen (its thinking, tool calls and text as they stream). Nothing is
 * asked of the agent for it. The working line puts it into words.
 */
export type Phase =
  | { kind: "waiting" }
  | { kind: "starting" }
  | { kind: "thinking" }
  | { kind: "writing" }
  | { kind: "planning" }
  | { kind: "reading"; name: string | null }
  | { kind: "searching" }
  | { kind: "editing"; name: string | null }
  | { kind: "tests" }
  | { kind: "building" }
  | { kind: "git" }
  | { kind: "installing" }
  | { kind: "command" }
  | { kind: "web_search" }
  | { kind: "web_page"; host: string | null }
  | { kind: "browsing"; host: string | null }
  | { kind: "agent_start" }
  | { kind: "agent_message" }
  | { kind: "agent_wait" }
  | { kind: "helper" }
  | { kind: "canvas_draw" }
  | { kind: "canvas_read" }
  | { kind: "memory" }
  | { kind: "remember" }
  | { kind: "tasks" }
  | { kind: "tool"; tool: string };

type Input = Record<string, unknown>;

function inputOf(part: Extract<ChatPart, { type: "tool" }>): Input {
  if (part.input && typeof part.input === "object") return part.input as Input;
  try {
    const parsed = JSON.parse(part.inputJson) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Input) : {};
  } catch {
    // Still streaming: what's there so far isn't whole JSON yet.
    return {};
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The file a tool works on, as its name only. */
function fileName(input: Input): string | null {
  const changes = Array.isArray(input.changes) ? (input.changes[0] as Input | undefined) : undefined;
  const path = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path) ?? str(input.filePath) ?? str(changes?.path);
  if (!path) return null;
  return path.split(/[\\/]/).filter(Boolean).pop() ?? null;
}

function hostOf(url: unknown): string | null {
  const s = str(url);
  if (!s) return null;
  try {
    return new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** What a shell command is for, by what it runs. */
export function commandPhase(command: unknown): Phase {
  const c = (Array.isArray(command) ? command.join(" ") : str(command) ?? "").toLowerCase();
  if (/(^|[\s;&|/])(jest|vitest|pytest|mocha|playwright)\b|\b(npm|pnpm|yarn|bun)( -\S+)* (run )?test|\btsx --test|\b(cargo|go|swift|dotnet) test|\bnode --test|\brspec\b|\bphpunit\b/.test(c)) return { kind: "tests" };
  if (/\b(tsc|typecheck|webpack|vite build|esbuild|make|cargo build|go build|xcodebuild|gradle|mvn)\b|\b(npm|pnpm|yarn|bun)( -\S+)* (run )?build/.test(c)) return { kind: "building" };
  if (/(^|[\s;&|])git\s/.test(c) || /^git$/.test(c)) return { kind: "git" };
  if (/\b(npm|pnpm|yarn|bun)( -\S+)* (install|i|add)\b|\bpip3? install\b|\bbrew install\b|\bcargo add\b/.test(c)) return { kind: "installing" };
  return { kind: "command" };
}

/** A tool call, in words: what kind of work it is. */
export function toolPhase(name: string, input: Input): Phase {
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
  const tool = (mcp ? mcp[2] : name).toLowerCase();
  switch (tool) {
    case "bash":
    case "shell":
    case "exec_command":
      return commandPhase(input.command ?? input.cmd);
    case "read":
    case "viewimage":
    case "read_file":
    case "notebookread":
      return { kind: "reading", name: fileName(input) };
    case "grep":
    case "glob":
    case "search":
    case "ls":
    case "list_files":
      return { kind: "searching" };
    case "edit":
    case "write":
    case "multiedit":
    case "notebookedit":
    case "apply_patch":
    case "delete":
    case "move":
      return { kind: "editing", name: fileName(input) };
    case "websearch":
    case "web_search":
      return { kind: "web_search" };
    case "webfetch":
    case "fetch":
      return { kind: "web_page", host: hostOf(input.url) };
    case "agent":
    case "task":
      return { kind: "helper" };
    case "todowrite":
    case "exitplanmode":
    case "update_plan":
      return { kind: "planning" };
    case "think":
      return { kind: "thinking" };
    // Feynest's own tools.
    case "spawn_browser":
    case "browser_navigate":
      return { kind: "browsing", host: hostOf(input.url) };
    case "spawn_terminal":
    case "request_agent":
      return { kind: "agent_start" };
    case "send_prompt_to_node":
    case "send_to_connected":
    case "hand_off":
    case "hand_over_task":
      return { kind: "agent_message" };
    case "wait_for_nodes":
      return { kind: "agent_wait" };
    case "draw":
    case "change_drawing":
    case "delete_drawing":
    case "spawn_note":
    case "update_note":
    case "focus_node":
    case "present_tour":
    case "arrange_nodes":
    case "group_in_section":
      return { kind: "canvas_draw" };
    case "read_canvas":
    case "list_nodes":
    case "get_node_state":
    case "get_workspace_summary":
      return { kind: "canvas_read" };
    case "recall":
    case "query_memory":
      return { kind: "memory" };
    case "remember":
    case "forget":
      return { kind: "remember" };
  }
  if (tool.startsWith("browser_")) return { kind: "browsing", host: hostOf(input.url) };
  if (/(^|_)tasks?($|_)/.test(tool) || tool === "take_part" || tool === "report_part") return { kind: "tasks" };
  return { kind: "tool", tool: tool.replace(/_/g, " ") };
}

/** The phase of the turn in progress: what its latest step is doing. */
export function currentPhase(t: Pick<ChatTranscript, "messages" | "approvals" | "questions">): Phase {
  if (waitsOnYou(t)) return { kind: "waiting" };
  const last = t.messages[t.messages.length - 1];
  if (!last || last.role !== "assistant" || last.parts.length === 0) return { kind: "starting" };
  // A tool still running says the most; several can run at once, so the latest.
  for (let i = last.parts.length - 1; i >= 0; i--) {
    const p = last.parts[i];
    if (p.type === "tool" && p.status === "running") return toolPhase(p.name, inputOf(p));
  }
  const tail = last.parts[last.parts.length - 1];
  if (tail.type === "text" && !tail.done) return { kind: "writing" };
  // Thinking, or between one step and the next.
  return { kind: "thinking" };
}

/** The step of its plan the agent is on, if it keeps one. */
export function activeStep(t: Pick<ChatTranscript, "plan">): { n: number; of: number; text: string } | null {
  const steps = t.plan ?? [];
  const i = steps.findIndex((s) => s.status === "active");
  return i < 0 ? null : { n: i + 1, of: steps.length, text: steps[i].text };
}

/** A key that changes when the phase does, to time how long it has lasted. */
export function phaseKey(p: Phase): string {
  return JSON.stringify(p);
}

/** Before anything comes back, or after long thought: a playful word instead of a plain one. */
export const PLAYFUL_AFTER_MS = 15_000;
/** How long each playful word stays before the next. */
export const PLAYFUL_EVERY_MS = 10_000;

export function isPlayful(p: Phase, phaseMs: number): boolean {
  return p.kind === "starting" || (p.kind === "thinking" && phaseMs >= PLAYFUL_AFTER_MS);
}
