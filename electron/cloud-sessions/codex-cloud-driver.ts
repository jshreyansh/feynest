import { StringDecoder } from "node:string_decoder";
import type { ChatAttachment, ChatModelOption, ChatSettings } from "../../shared/chat-events";
import { defaultCapabilitiesFor } from "../../shared/agent-capabilities";
import type { ObservationV1 } from "../../shared/execution-target";
import type { ChatDriver, DriverOptions } from "../manager-chat/drivers";
import { returnUnsent } from "../manager-chat/unsent";

export interface CodexCloudDriverOptions extends DriverOptions {
  environmentId?: string;
  /** Shared live-discovered Codex models (falls back to default catalog). */
  models?: readonly ChatModelOption[];
  initialSettings?: Partial<ChatSettings>;
  onCreateAttempt?: () => void;
  onObservation?: (state: ObservationV1["remoteState"], reason?: string) => void;
}

/** One exec process per explicit turn. A failed create is never retried. */
export function startCodexCloudDriver(options: CodexCloudDriverOptions): ChatDriver {
  let sessionId = options.sessionId;
  let child: ReturnType<DriverOptions["spawn"]> | null = null;
  let closed = false;
  let interrupted = false;
  let interruptionSignal = "SIGINT";
  let turn = 0;
  let exitPromise = Promise.resolve();
  const pending: Array<{ text: string; attachments: readonly ChatAttachment[]; id?: string }> = [];
  const models = options.models && options.models.length > 0 ? [...options.models] : defaultCapabilitiesFor("codex").models;
  const settings: ChatSettings = {
    model: options.initialSettings?.model ?? null,
    effort: options.initialSettings?.effort ?? null,
    mode: null,
  };
  // Advertise Model & Effort controls immediately so ComposerSettings renders
  // the exact same chips as local Codex Chat (minus local sandbox modes).
  options.emit({ kind: "capabilities", models, modes: [] });
  options.emit({ kind: "settings", settings: { ...settings } });

  const send = (text: string, attachments: readonly ChatAttachment[] = [], id?: string) => {
    if (closed) return;
    if (child) { pending.push({ text, attachments, id }); return; }
    const unsupported = attachments.filter((item) => item.kind !== "image" || !item.path);
    if (unsupported.length) {
      options.emit({ kind: "turn_ended", outcome: "error", error: "Codex Cloud supports image attachments only. Send images, text, or a repository reference." });
      return;
    }
    const imageArgs = attachments.flatMap((item) => ["-i", item.path]);
    const modelArgs = settings.model ? ["-m", settings.model] : [];
    const effortArgs = settings.effort ? ["--effort", settings.effort] : [];
    const args = ["exec", ...(sessionId ? ["resume"] : []), "--cloud", "--json",
      ...modelArgs, ...effortArgs, ...imageArgs,
      ...(options.environmentId ? ["--env", options.environmentId] : []), ...(sessionId ? [sessionId] : []), text];
    const currentTurn = ++turn;
    interrupted = false;
    interruptionSignal = "SIGINT";
    let proc: ReturnType<DriverOptions["spawn"]>;
    try {
      options.emit({ kind: "started" });
      options.onObservation?.("starting", "Waiting for the cloud thread ID. Do not retry while starting.");
      if (!sessionId) options.onCreateAttempt?.();
      // bridgeArgs are deliberately excluded: localhost MCP cannot reach a vendor VM.
      const env = { ...options.env };
      for (const key of Object.keys(env)) if (/^(FEYNEST_|TACIT_|CONDUCTOR_)/.test(key)) delete env[key];
      proc = options.spawn(options.command, args, { cwd: options.cwd, env, stdio: "pipe" });
      child = proc;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.onObservation?.("failed", message);
      options.emit({ kind: "turn_ended", outcome: "error", error: message });
      return;
    }
    let resolveExit!: () => void;
    exitPromise = new Promise<void>((resolve) => { resolveExit = resolve; });
    let buffer = "";
    const decoder = new StringDecoder("utf8");
    let stderr = "";
    let mutationUnknown = false;
    let completed = false;
    let succeeded = false;
    let finished = false;
    let protocolError: string | null = null;
    const seen = new Set<string>();
    const endTurn = (outcome: "success" | "error" | "interrupted", error?: string) => {
      if (completed) return;
      completed = true;
      succeeded = outcome === "success";
      options.onObservation?.(outcome === "success" ? "finished" : outcome === "interrupted" || /outcome is unknown|outcome unknown/i.test(error ?? "") ? "unknown" : "failed", error);
      options.emit({ kind: "turn_ended", outcome, ...(error ? { error } : {}) });
    };
    const line = (raw: string) => {
      if (!raw.trim() || protocolError) return;
      let event: Record<string, any>;
      try { event = JSON.parse(raw); } catch { protocolError = "Codex Cloud returned malformed JSON. The remote outcome is unknown; do not automatically retry."; return; }
      if (!event || typeof event !== "object" || Array.isArray(event)) { protocolError = "Invalid Codex Cloud event. The remote outcome is unknown."; return; }
      if (event.type === "thread.started" && typeof event.thread_id === "string" && event.thread_id.trim()) {
        if (sessionId && sessionId !== event.thread_id) { protocolError = "Codex Cloud returned a different thread ID. The remote outcome is unknown."; return; }
        sessionId = event.thread_id;
        // Notify immediately, before any later message or turn result.
        options.emit({ kind: "session", sessionId: event.thread_id });
        options.onObservation?.("working");
      } else if (event.type === "turn.started") {
        options.onObservation?.("working");
      } else if (event.type === "item.completed" && event.item?.type === "agent_message" && typeof event.item.text === "string") {
        const key = `cloud:${currentTurn}:${event.item.id ?? seen.size}:${event.item.phase ?? "message"}`;
        if (seen.has(key)) return;
        seen.add(key);
        options.emit({ kind: "block_start", key, block: "text" });
        options.emit({ kind: "text_delta", key, text: event.item.text });
        options.emit({ kind: "block_done", key, text: event.item.text });
      } else if (event.type === "turn.completed") {
        // Cloud usage is not reported accurately. Never publish synthetic zero counts.
        if (!sessionId) { protocolError = "Codex Cloud completed without a thread ID. The remote outcome is unknown; do not retry create."; return; }
        endTurn("success");
      } else if (event.type === "turn.failed" || event.type === "error") {
        endTurn("error", event.error?.message ?? event.message ?? "Codex Cloud failed. Do not automatically retry.");
      }
    };
    const drain = () => {
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) { const raw = buffer.slice(0, at); buffer = buffer.slice(at + 1); line(raw); }
      if (buffer.length > 1024 * 1024) { protocolError = "Codex Cloud output exceeded the safety limit. The remote outcome is unknown."; buffer = ""; proc.kill("SIGINT"); }
    };
    proc.stdout.on("data", (chunk: Buffer | string) => { buffer += typeof chunk === "string" ? chunk : decoder.write(chunk); drain(); });
    proc.stderr.on("data", (chunk: Buffer | string) => {
      stderr = (stderr + chunk.toString()).slice(-16_384);
      if (stderr.includes("mutation outcome unknown")) mutationUnknown = true;
    });
    const finish = (code: number | null, spawnError?: string) => {
      if (finished) return;
      finished = true;
      buffer += decoder.end(); drain(); if (buffer.trim()) line(buffer);
      if (child === proc) child = null;
      const detail = spawnError ?? protocolError ?? (stderr.trim() || `Codex Cloud exited with code ${code ?? "unknown"}.`);
      if (!completed) endTurn(interrupted ? "interrupted" : "error", interrupted
        ? `${interruptionSignal} sent. Remote cancellation is not confirmed; check the vendor before resuming.`
        : `${mutationUnknown && !detail.includes("mutation outcome unknown") ? "mutation outcome unknown; " : ""}${detail}${!sessionId ? " No thread ID was received. The create outcome is unknown; do not automatically retry." : ""}`);
      resolveExit();
      if (closed) options.emit({ kind: "exited", code });
      else if (code === 0 && succeeded && !interrupted && !protocolError) { const next = pending.shift(); if (next) send(next.text, next.attachments, next.id); }
      else returnUnsent(pending, options.emit);
    };
    proc.on("error", (error) => finish(null, error.message));
    proc.on("close", (code) => finish(code));
    // exec waits for EOF even when the prompt is an argument.
    proc.stdin.on("error", (error) => { options.log?.(`codex cloud stdin: ${error.message}`); });
    proc.stdin.end();
  };

  return {
    send,
    oneAtATime: true,
    interrupt: () => { returnUnsent(pending, options.emit); if (child) { interrupted = true; interruptionSignal = "SIGINT"; child.kill("SIGINT"); } },
    answer: () => "gone",
    answerQuestion: () => "gone",
    configure: (change) => {
      if (change.model !== undefined) settings.model = change.model;
      if (change.effort !== undefined) settings.effort = change.effort;
      options.emit({ kind: "settings", settings: { ...settings } });
    },
    stop: () => { closed = true; pending.length = 0; if (child) { interrupted = true; interruptionSignal = "SIGTERM"; child.kill("SIGTERM"); } else options.emit({ kind: "exited", code: null }); },
    forceKill: () => { child?.kill("SIGKILL"); },
    get waitForExit() { return exitPromise; },
  };
}
