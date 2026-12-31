/** Parser-local correlation. Sources/trace are consumed and removed by ChatEngine. */
import type { ChatEvent } from "./chat-events";
import { patchSubagentRun, isSubagentTerminal, type SubagentRun, type SubagentRunPatch, type SubagentTraceEntry } from "./chat-subagents";
export type WireObject = Record<string, unknown>;
export const object = (v: unknown): WireObject => v !== null && typeof v === "object" && !Array.isArray(v) ? v as WireObject : {};
export const string = (v: unknown): string | undefined => typeof v === "string" && v.length > 0 ? v : undefined;
export interface SubagentSource {
  outputFilePath?: string;
  childSessionId?: string;
  childThreadId?: string;
  conversationId?: string;
}
export class SubagentStream {
  runs: Record<string, SubagentRun> = {};
  aliases = new Map<string, string>();
  sequence = 0;
  inputs = new Map<string, WireObject>();
  callNames = new Map<string, string>();
  childText = new Map<string, string>();
  // One generation per parser instance; event IDs remain stable when replayed.
  generation = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  find(...keys: (string | undefined)[]): SubagentRun | undefined {
    for (const key of keys) {
      const id = key && this.aliases.get(key);
      if (id && this.runs[id])
        return this.runs[id];
    }
    return undefined;
  }
  emit(patch: Omit<SubagentRunPatch, "id"> & {
    id?: string;
  }, keys: (string | undefined)[], at: string, trace?: SubagentTraceEntry[], source?: SubagentSource, fresh = false): ChatEvent[] {
    const old = fresh ? undefined : this.find(...keys);
    const id = patch.id ?? old?.id ?? `sa-${this.generation}-${++this.sequence}`;
    const complete: SubagentRunPatch = {
      ...patch, id,
      ...(patch.title ? { title: patch.title.slice(0, 240) } : {}),
      ...(patch.headline ? { headline: patch.headline.slice(0, 480) } : {}),
      ...(patch.description ? { description: patch.description.slice(0, 2000) } : {}),
      ...(patch.brief ? { brief: patch.brief.slice(0, 16000) } : {}),
      ...(patch.result ? { result: { ...patch.result, text: patch.result.text.slice(0, 32000) } } : {}),
    };
    this.runs = patchSubagentRun(this.runs, complete, at);
    for (const key of keys)
      if (key)
        this.aliases.set(key, id);
    return [{ kind: "subagent_run", patch: complete, at, ...(trace?.length ? { trace } : {}), ...(source ? { source } : {}) }];
  }
}
const streams = new WeakMap<object, SubagentStream>();
export function subagentStream(state: object): SubagentStream {
  let s = streams.get(state);
  if (!s) {
    s = new SubagentStream();
    streams.set(state, s);
  }
  return s;
}
export function runState(status: unknown): SubagentRun["state"] | undefined {
  const s = String(status).toLowerCase();
  return ({
    completed: "completed",
    complete: "completed",
    done: "completed",
    finished: "completed",
    succeeded: "completed",
    success: "completed",
    failed: "failed",
    error: "failed",
    errored: "failed",
    timeout: "failed",
    timed_out: "failed",
    killed: "cancelled",
    stopped: "cancelled",
    cancelled: "cancelled",
    canceled: "cancelled",
    closed: "cancelled",
    aborted: "cancelled",
    interrupted: "cancelled",
    shutdown: "cancelled",
    running: "running",
    in_progress: "running",
    pending: "queued",
    queued: "queued",
    waiting: "waiting",
    blocked: "blocked",
  } as Record<string, SubagentRun["state"]>)[s];
}

export function hasActiveSubagents(state: object, provider?: import("./chat-subagents").SubagentProvider): boolean {
  const s = streams.get(state);
  if (!s) return false;
  return Object.values(s.runs).some((run) => !isSubagentTerminal(run.state) && (!provider || run.provider === provider));
}
export function publicTrace(blocks: unknown, at: string, prefix: string): SubagentTraceEntry[] {
  if (!Array.isArray(blocks))
    return [];
  return blocks.flatMap((value, i): SubagentTraceEntry[] => {
    const b = object(value), input = object(b.input);
    const id = `${prefix}:${string(b.id) ?? string(b.tool_use_id) ?? i}`;
    if (b.type === "text" && typeof b.text === "string")
      return [{ id, at, kind: "message", text: b.text.slice(0, 16000) }];
    if (b.type === "tool_use") {
      const file = string(input.file_path) ?? string(input.path);
      const name = string(b.name);
      return [
        {
          id, at, kind: "tool", toolCallId: string(b.id), toolName: name, status: "running", inputPreview: JSON.stringify(input).slice(0, 8000), ...(file ? { files: [{ path: file, action: /^(Edit|Write|apply_patch)$/i.test(name ?? "") ? "edited" : "read" }] } : {})
        }
      ];
    }
    if (b.type === "tool_result")
      return [
        {
          id, at, kind: "tool", toolCallId: string(b.tool_use_id), status: b.is_error ? "error" : "done", outputPreview: (typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "")).slice(0, 16000)
        }
      ];
    return [];
  });
}
export function claudeSubagents(state: object, msg: WireObject, at: string): ChatEvent[] {
  const s = subagentStream(state), message = object(msg.message), content = Array.isArray(message.content) ? message.content : [];
  const parent = string(msg.parent_tool_use_id);
  if (parent) {
    if (msg.type === "system")
      return [];
    const run = s.find(parent, string(msg.agent_id));
    const event = object(msg.event), block = object(event.content_block), delta = object(event.delta);
    const trace = publicTrace(content, at, string(message.id) ?? string(msg.uuid) ?? `child-${++s.sequence}`);
    // Streaming tool starts and public text only; private reasoning is never a trace.
    if (block.type === "tool_use")
      trace.push(...publicTrace([block], at, `child-${parent}`));
    if (delta.type === "text_delta" && typeof delta.text === "string")
      trace.push({ id: `delta-${++s.sequence}`, at, kind: "message", text: delta.text.slice(0, 16000) });
    return s.emit({
      provider: "claude", subagentId: string(msg.agent_id) ?? run?.subagentId ?? parent, native: { ...run?.native, ...(string(msg.agent_id) ? { agentId: string(msg.agent_id) } : {}) }, parent: { toolCallId: parent }, headline: trace.find(t => t.toolName)?.toolName ?? run?.headline, observation: { live: true, trace: "partial" }, capabilities: { fullTrace: true }
    }, [parent, string(msg.agent_id)], at, trace);
  }
  const out: ChatEvent[] = [];
  if (msg.type === "assistant")
    for (const v of content) {
      const b = object(v), input = object(b.input), call = string(b.id);
      if ((b.name !== "Agent" && b.name !== "Task") || !call)
        continue;
      out.push(...s.emit({
        provider: "claude", subagentId: string(input.resume) ?? call, title: string(input.description) ?? string(input.subagent_type) ?? "Subagent", brief: string(input.prompt), role: string(input.subagent_type), background: input.run_in_background === true, parent: { toolCallId: call, messageId: string(message.id) }, native: { spawnCallId: call }, state: "running", capabilities: { stop: false }
      }, [call], at));
    }
  if (msg.type === "user")
    for (const v of content) {
      const b = object(v), call = string(b.tool_use_id), old = s.find(call);
      if (!old || b.type !== "tool_result" || old.background || old.native?.taskId)
        continue;
      const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
      // An asynchronous handoff is not a final result; synchronous completions
      // often include agentId/output_file for resumption and must settle.
      if (/async agent launched|running in background|launched in background/i.test(text))
        continue;
      out.push(...s.emit({ state: b.is_error ? "failed" : "completed", result: { text: text.slice(0, 16000), complete: true }, observation: { live: false } }, [call], at));
    }
  const entries = msg.subtype === "background_tasks_changed" ? (Array.isArray(msg.tasks) ? msg.tasks.map(object) : []) : /^task_/.test(String(msg.subtype)) ? [{ ...msg, ...object(msg.patch) }] : [];
  for (const t of entries) {
    if (t.ambient === true || t.skip_transcript === true)
      continue;
    const task = string(t.task_id), call = string(t.tool_use_id), nativeRun = string(t.run_id), agent = string(t.agent_id);
    const old = s.find(call, nativeRun, task, agent);
    if (msg.subtype === "background_tasks_changed" && !old && Object.values(s.runs).some(r => !r.native?.taskId && !isSubagentTerminal(r.state)))
      continue;
    if (!task || (!/agent|teammate|workflow/.test(String(t.task_type)) && !old))
      continue;
    const fresh = Boolean(old && ((nativeRun && old.native?.runId && nativeRun !== old.native.runId) || (msg.subtype === "task_started" && call && old.parent.toolCallId && call !== old.parent.toolCallId)));
    const u = object(t.usage), status = runState(t.status);
    out.push(...s.emit({
      provider: "claude", providerSessionId: string(t.session_id), subagentId: agent ?? old?.native?.agentId ?? task, native: {
        ...(fresh ? {} : old?.native), taskId: task, ...(nativeRun ? { runId: nativeRun } : {}), ...((agent ?? old?.native?.agentId) ? { agentId: agent ?? old?.native?.agentId } : {}), ...(call ? { spawnCallId: call } : {})
      }, parent: { ...(old?.parent ?? {}), ...(call ? { toolCallId: call } : {}) }, title: old?.title ?? string(t.description) ?? task, description: string(t.description), lastToolName: string(t.last_tool_name), role: string(t.subagent_type) ?? old?.role, brief: string(t.prompt), headline: string(t.last_tool_name) ?? string(t.description), background: typeof t.is_backgrounded === "boolean" ? t.is_backgrounded : old?.background ?? true, state: status ?? (fresh ? "running" : old?.state ?? "running"), ...(string(t.summary) ? { result: { text: String(t.summary), complete: Boolean(status && isSubagentTerminal(status)) } } : {}), ...(Object.keys(u).length ? {
        usage: {
          tokens: typeof u.total_tokens === "number" ? u.total_tokens : undefined, toolCalls: typeof u.tool_uses === "number" ? u.tool_uses : undefined, durationMs: typeof u.duration_ms === "number" ? u.duration_ms : undefined, scope: "run"
        }
      } : {}), capabilities: {
        stop: (t.task_type === "local_agent" || old?.capabilities.stop === true) && t.off_host !== true, ...(string(t.output_file) ? { fullTrace: true } : {})
      }, observation: { live: !(status && isSubagentTerminal(status)), trace: "partial" }
    }, [nativeRun, call, task, agent], at, undefined, string(t.output_file) ? { outputFilePath: String(t.output_file) } : undefined, fresh));
  }
  if (msg.subtype === "background_tasks_changed") {
    const listed = new Set(entries.map(t => string(t.task_id)));
    for (const run of Object.values(s.runs))
      if (run.background && run.native?.taskId && !listed.has(run.native.taskId) && !isSubagentTerminal(run.state))
        out.push(...s.emit({ id: run.id, observation: { live: false, reason: "No longer listed; final outcome unconfirmed" } }, [], at));
  }
  return out;
}
export function codexSubagents(state: {
  threadId: string | null;
  turnId: string | null;
}, msg: WireObject, at: string): {
  events: ChatEvent[];
  child: boolean;
} {
  const s = subagentStream(state), p = object(msg.params), item = object(p.item), thread = string(p.threadId) ?? string(object(p.thread).id);
  const child = Boolean(state.threadId && thread && thread !== state.threadId);
  if (child) {
    const old = s.find(thread);
    if (!old)
      return { events: [], child: true };
    const toolName = string(item.tool) ?? string(item.type), text = string(item.text) ?? string(p.delta);
    const trace: SubagentTraceEntry[] = [];
    if (text && !/reasoning/i.test(String(msg.method)))
      trace.push({ id: `${string(item.id) ?? "delta"}:${++s.sequence}`, kind: "message", at, text: text.slice(0, 16000) });
    if (item.id && item.type !== "reasoning" && item.type !== "agentMessage")
      trace.push({
        id: `${item.id}:${msg.method}`, at, kind: "tool", toolName, toolCallId: String(item.id), status: msg.method === "item/completed" ? "done" : "running", inputPreview: JSON.stringify(item).slice(0, 8000)
      });
    const ended = msg.method === "turn/completed" ? runState(object(p.turn).status) : undefined;
    return {
      child: true, events: s.emit({
        id: old.id, headline: toolName ?? text?.slice(0, 240), ...(ended ? { state: ended } : {}), observation: { trace: "partial", live: !ended }, capabilities: { fullTrace: true }
      }, [thread], at, trace, { childThreadId: thread })
    };
  }
  if (item.type !== "collabAgentToolCall")
    return { events: [], child: false };
  const op = String(item.tool ?? item.operation ?? "spawn"), call = string(item.id);
  const states = object(item.agentsStates), receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter((v): v is string => typeof v === "string") : Object.keys(states);
  const events: ChatEvent[] = [];
  for (const receiver of receivers) {
    const old = s.find(receiver), a = object(states[receiver]);
    const reported = runState(a.status ?? (typeof states[receiver] === "string" ? states[receiver] : undefined));
    const execution = /spawn|resume/.test(op) || (/send.?input/i.test(op) && old && isSubagentTerminal(old.state));
    const fresh = Boolean(execution && old && old.native?.spawnCallId !== call);
    events.push(...s.emit({
      provider: "codex", providerSessionId: state.threadId ?? undefined, subagentId: receiver, native: { childThreadId: receiver, ...(execution && call ? { spawnCallId: call } : {}) }, parent: execution ? { turnId: state.turnId ?? undefined, toolCallId: call } : old?.parent, title: old?.title ?? "Subagent", brief: string(item.prompt), model: string(item.model), state: reported ?? (/close/.test(op) && msg.method === "item/completed" ? "cancelled" : execution ? "running" : old?.state ?? "unknown"), ...(string(a.message) ? { result: { text: String(a.message), complete: reported === "completed" } } : {}), observation: {
        trace: old?.observation.trace ?? "unavailable", live: !(reported && isSubagentTerminal(reported)), reason: "Only reported child activity is observed"
      }, capabilities: { stop: false, fullTrace: old?.capabilities.fullTrace ?? false }, headline: op
    }, [receiver, ...(execution ? [call ? `${call}:${receiver}` : undefined] : [])], at, [
      {
        id: `${call}:${receiver}:${msg.method}`, at, kind: "status", text: JSON.stringify({
          operation: op, senderThreadId: item.senderThreadId, receiverThreadIds: item.receiverThreadIds, reasoningEffort: item.reasoningEffort, agentsStates: item.agentsStates
        }).slice(0, 8000)
      }
    ], { childThreadId: receiver }, fresh));
  }
  return { events, child: false };
}
export function acpSubagents(state: object & { provider?: import("./chat-subagents").SubagentProvider; providerName?: string; customAgentId?: string }, update: WireObject, at: string): {
  events: ChatEvent[];
  child: boolean;
} {
  const s = subagentStream(state), meta = object(update._meta);
  const opencodeChildMeta = object(meta["opencode/child-session"]);
  const genericChildMeta = Object.keys(opencodeChildMeta).length > 0
    ? opencodeChildMeta
    : Object.keys(object(meta["acp/child-session"])).length > 0
      ? object(meta["acp/child-session"])
      : Object.keys(object(meta["child-session"])).length > 0
        ? object(meta["child-session"])
        : object(meta.subagent);
  const childMeta = genericChildMeta;
  const resolvedProvider: import("./chat-subagents").SubagentProvider =
    state.provider ?? (Object.keys(opencodeChildMeta).length > 0 ? "opencode" : "opencode");
  const identity = {
    ...(state.providerName ? { providerName: state.providerName } : {}),
    ...(state.customAgentId ? { customAgentId: state.customAgentId } : {}),
  };
  const call = string(update.toolCallId), prefix = call?.includes(":") ? call.slice(0, call.indexOf(":")) : undefined;
  const childId = string(childMeta.id) ?? string(childMeta.sessionId) ?? prefix;
  if (childId) {
    if (["usage_update", "session_info_update", "compaction_update", "available_commands_update"].includes(String(update.sessionUpdate)))
      return { events: [], child: true };
    const old = s.find(childId, string(childMeta.toolCallId), string(childMeta.parentToolCallId)), content = object(update.content), name = string(update.name) ?? string(update.title), kind = String(update.sessionUpdate);
    const trace: SubagentTraceEntry[] = [];
    const toolInput = object(update.rawInput), toolFile = string(toolInput.file_path) ?? string(toolInput.path) ?? string(toolInput.Path);
    const files = toolFile ? [{ path: toolFile, action: /edit|write|patch/i.test(name ?? "") ? "edited" as const : "read" as const }] : undefined;
    if (kind === "agent_message_chunk" || kind === "user_message_chunk") {
      if (typeof content.text === "string")
        trace.push({ id: `acp-${++s.sequence}`, at, kind: "message", text: content.text.slice(0, 16000) });
    }
    else if (/^tool_call/.test(kind))
      trace.push({
        id: `${call}:${update.status}`, at, kind: "tool", toolCallId: call, toolName: name, files, status: update.status === "failed" ? "error" : update.status === "completed" ? "done" : "running", ...(update.rawInput ? { inputPreview: JSON.stringify(update.rawInput).slice(0, 8000) } : {}), ...(update.content ? { outputPreview: JSON.stringify(update.content).slice(0, 16000) } : {})
      });
    else if (kind === "plan")
      trace.push({ id: `plan-${++s.sequence}`, at, kind: "status", text: JSON.stringify(update.entries ?? []).slice(0, 8000) });
    // Child tool completion is a step, never proof that the child session ended.
    if (kind === "agent_message_chunk" && typeof content.text === "string") {
      s.childText.set(childId, ((s.childText.get(childId) ?? "") + content.text).slice(-32000));
    }
    const parentCall = string(childMeta.toolCallId) ?? string(childMeta.parentToolCallId);
    const usage = object(update.usage);
    const childMetaState = runState(childMeta.status ?? childMeta.state);
    return {
      child: true, events: s.emit({
        provider: resolvedProvider, ...identity, subagentId: childId, providerSessionId: string(childMeta.parentID) ?? string(childMeta.parentSessionId), native: {
          childSessionId: childId, parentSessionId: string(childMeta.parentID) ?? string(childMeta.parentSessionId), depth: typeof childMeta.depth === "number" ? childMeta.depth : undefined, ...(parentCall ? { spawnCallId: parentCall } : {})
        }, parent: {
          ...(parentCall ? { toolCallId: parentCall } : {}), ...(s.find(string(childMeta.parentID) ?? string(childMeta.parentSessionId)) ? { subagentRunId: s.find(string(childMeta.parentID) ?? string(childMeta.parentSessionId))!.id } : {})
        }, title: string(childMeta.title) ?? string(childMeta.name) ?? old?.title ?? "Subagent", ...(s.childText.has(childId) ? { result: { text: s.childText.get(childId)!, complete: Boolean(childMetaState && isSubagentTerminal(childMetaState)) } } : {}), state: childMetaState ?? old?.state ?? "running", headline: name ?? (kind === "agent_message_chunk" ? string(content.text)?.slice(0, 240) : old?.headline), observation: { trace: "partial", live: !(childMetaState && isSubagentTerminal(childMetaState)), reason: "Child updates are observed only while the parent prompt streams" }, capabilities: { stop: false, fullTrace: true }, ...(typeof usage.totalTokens === "number" ? { usage: { tokens: usage.totalTokens, scope: "subagent" } } : {})
      }, [childId, parentCall], at, trace, { childSessionId: childId })
    };
  }
  // Parent task calls only correlate to a child when the provider names that child,
  // or when completing a previously correlated delegation call.
  const parentName = string(update.name) ?? string(update.title) ?? "";
  const output = object(update.rawOutput);
  const outputText = extractAcpToolText(update);
  const explicitChild =
    string(output.childSessionId) ??
    string(output.sessionId) ??
    string(output.subagentId) ??
    string(object(meta["opencode/child-session-ref"]).id) ??
    string(object(meta["acp/child-session-ref"]).id);
  const isDelegationStart = Boolean(call && /^(task|subagent|agent|spawn_agent|delegate)$/i.test(parentName) && explicitChild);
  const existingDelegation = call && s.callNames.get(call) === "delegate" ? s.find(call, explicitChild) : undefined;
  if (call && (isDelegationStart || existingDelegation)) {
    s.callNames.set(call, "delegate");
    const input = update.rawInput ? object(update.rawInput) : (s.inputs.get(call) ?? {});
    if (update.rawInput) s.inputs.set(call, input);
    const childKey = explicitChild ?? existingDelegation?.subagentId;
    const parentProvider = state.provider ?? "opencode";
    const isAsyncHandoff = /async agent launched|running in background|launched in background/i.test(outputText);
    const nextState: SubagentRun["state"] =
      update.status === "failed"
        ? "failed"
        : update.status === "completed" && !isAsyncHandoff
          ? "completed"
          : existingDelegation?.state ?? "running";
    const settled = isSubagentTerminal(nextState);
    const resultText = outputText || existingDelegation?.result?.text;
    return {
      child: false, events: s.emit({
        ...(existingDelegation ? { id: existingDelegation.id } : {}),
        provider: parentProvider,
        ...identity,
        subagentId: childKey ?? call,
        native: { ...(existingDelegation?.native ?? {}), ...(childKey ? { childSessionId: childKey } : {}), spawnCallId: call },
        parent: { toolCallId: call },
        title: existingDelegation?.title ?? string(input.description) ?? string(input.title) ?? string(input.role) ?? (parentName || "Subagent"),
        brief: string(input.prompt) ?? string(input.task),
        state: nextState,
        ...(settled && resultText ? { result: { text: resultText, complete: nextState === "completed" } } : {}),
        observation: { trace: existingDelegation?.observation.trace ?? "partial", live: !settled },
        capabilities: { stop: false, fullTrace: true },
      }, [childKey, call], at, undefined, childKey ? { childSessionId: childKey } : undefined)
    };
  }
  const input = update.rawInput ? object(update.rawInput) : (call ? s.inputs.get(call) ?? {} : {}), rawName = string(update.name) ?? string(update.title) ?? "";
  if (call && update.rawInput)
    s.inputs.set(call, input);
  const remembered = call && s.find(`agy-call:${call}:0`);
  const rawToken = /invoke[_ ]subagent|manage[_ ]subagents|send[_ ]message/i.exec(rawName)?.[0]?.toLowerCase().replace(/ /g, "_");
  const parsedName = rawToken ?? (rawName.toLowerCase().includes("subagent") && string(input.Action) ? "manage_subagents" : undefined);
  if (call && parsedName)
    s.callNames.set(call, parsedName);
  const name = parsedName ?? (call ? s.callNames.get(call) : undefined) ?? (remembered ? "invoke_subagent" : "");
  if (!call || !name)
    return { child: false, events: [] };
  const agyProvider = state.provider ?? "antigravity";
  if (name !== "invoke_subagent") {
    const events: ChatEvent[] = [];
    const action = string(input.Action)?.toLowerCase();
    const completed = update.status === "completed";
    if (name === "manage_subagents" && completed && action === "kill_all") {
      for (const run of Object.values(s.runs)) {
        if (run.provider !== agyProvider || isSubagentTerminal(run.state))
          continue;
        events.push(...s.emit({ id: run.id, state: "cancelled", headline: "Stopped", capabilities: { stop: false } }, [], at, [{ id: `${call}:${run.id}:kill_all`, at, kind: "status", text: JSON.stringify({ operation: name, input }).slice(0, 8000) }]));
      }
      return { child: false, events };
    }
    if (name === "manage_subagents" && completed && action === "list") {
      for (const entry of parseListedSubagents(outputText)) {
        const old = s.find(entry.conversationId);
        if (!old || isSubagentTerminal(old.state))
          continue;
        const reported = entry.state === "idle" ? "completed" : runState(entry.state);
        if (reported && isSubagentTerminal(reported)) {
          events.push(...s.emit({ id: old.id, state: reported, headline: reported === "completed" ? "Finished" : "Stopped", capabilities: { stop: false } }, [], at, [{ id: `${call}:${old.id}:list:${reported}`, at, kind: "status", text: JSON.stringify({ operation: name, state: entry.state }).slice(0, 8000) }]));
        }
      }
      return { child: false, events };
    }
    const recipients = Array.isArray(input.ConversationIds) ? input.ConversationIds : [input.Recipient];
    const isKill = name === "manage_subagents" && completed && action === "kill";
    for (const id of recipients) {
      const old = s.find(string(id));
      if (!old)
        continue;
      const patch = isKill && !isSubagentTerminal(old.state)
        ? { id: old.id, state: "cancelled" as const, headline: "Stopped", capabilities: { stop: false } }
        : { id: old.id, headline: name, capabilities: { stop: false } };
      events.push(...s.emit(patch, [], at, [{ id: `${call}:${id}:${update.status}`, at, kind: "status", text: JSON.stringify({ operation: name, input }).slice(0, 8000) }]));
    }
    return { child: false, events };
  }
  const batch = Array.isArray(input.Subagents) ? input.Subagents.map(object) : [input];
  const events: ChatEvent[] = [];
  const extractedIds = extractConversationIds(update, outputText);
  batch.forEach((agent, i) => {
    const key = `agy-call:${call}:${i}`, old = s.find(key), child = string(agent.ConversationId) ?? extractedIds[i] ?? (batch.length === 1 ? extractedIds[0] : undefined);
    // A successful invocation proves dispatch only; nested ACP streaming is unverified.
    events.push(...s.emit({
      provider: agyProvider, ...identity, subagentId: child ?? old?.subagentId ?? key, native: { spawnCallId: call }, parent: { toolCallId: call }, title: string(agent.Role) ?? old?.title ?? "Subagent", role: string(agent.TypeName) ?? old?.role, brief: string(agent.Prompt), ...(batch.length > 1 ? { groupId: call, groupEvidence: "provider" } : {}), state: update.status === "failed" ? "failed" : old?.state ?? "running", observation: { trace: "unavailable", live: false, reason: "Nested streaming has not been verified for this provider" }, capabilities: { stop: false, fullTrace: false }
    }, [key, child], at, [
      {
        id: `${key}:${update.status}`, at, kind: "status", text: JSON.stringify({ operation: name, Role: agent.Role, TypeName: agent.TypeName, Workspace: agent.Workspace }).slice(0, 8000)
      }
    ], child ? { conversationId: child } : undefined));
  });
  return { events, child: false };
}

function extractAcpToolText(update: WireObject): string {
  const content = Array.isArray(update.content) ? update.content : [];
  const parts: string[] = [];
  for (const item of content) {
    const rec = object(item);
    if (rec.type === "content") {
      const text = string(object(rec.content).text);
      if (text)
        parts.push(text);
    }
    else if (typeof rec.text === "string" && rec.text) {
      parts.push(rec.text);
    }
  }
  if (parts.length > 0)
    return parts.join("\n");
  if (typeof update.rawOutput === "string")
    return update.rawOutput;
  const raw = object(update.rawOutput);
  return string(raw.output) ?? string(raw.text) ?? "";
}

function extractConversationIds(update: WireObject, outputText: string): string[] {
  const ids: string[] = [];
  const push = (id: string | undefined) => {
    if (id && !ids.includes(id))
      ids.push(id);
  };
  const raw = object(update.rawOutput);
  push(string(raw.conversationId));
  if (Array.isArray(raw.subagents)) {
    for (const item of raw.subagents)
      push(string(object(item).conversationId));
  }
  if (outputText) {
    const re = /"conversationId"\s*:\s*"([^"]+)"/g;
    for (let m = re.exec(outputText); m; m = re.exec(outputText))
      push(m[1]);
  }
  return ids;
}

function parseListedSubagents(text: string): Array<{ conversationId: string; state: string }> {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start)
    return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (!Array.isArray(parsed))
      return [];
    return parsed.flatMap((entry) => {
      const rec = object(entry);
      const conversationId = string(rec.conversationId);
      const state = string(rec.state)?.toLowerCase();
      return conversationId && state ? [{ conversationId, state }] : [];
    });
  }
  catch {
    return [];
  }
}

/** Settle Antigravity subagents when the host delivers their completion `<SYSTEM_MESSAGE>` reply. */
export function settleAcpSystemMessages(state: object, text: string, at: string): ChatEvent[] {
  if (!text.includes("<SYSTEM_MESSAGE>") || !text.includes("sender="))
    return [];
  const s = subagentStream(state);
  const events: ChatEvent[] = [];
  const blockRe = /<SYSTEM_MESSAGE>([\s\S]*?)<\/SYSTEM_MESSAGE>/g;
  for (let m = blockRe.exec(text); m; m = blockRe.exec(text)) {
    const body = m[1];
    const msg = /\[Message\][^\n]*?\bsender=([^\s\]]+)[^\n]*?\bcontent=([\s\S]*)$/.exec(body);
    if (!msg)
      continue;
    const sender = msg[1].trim();
    const content = msg[2].trim();
    const old = s.find(sender);
    if (!old || isSubagentTerminal(old.state))
      continue;
    events.push(...s.emit({
      id: old.id,
      state: "completed",
      headline: "Finished",
      ...(content ? { result: { text: content, complete: true } } : {}),
      capabilities: { stop: false },
    }, [], at, [{ id: `sysmsg:${old.id}:${at}`, at, kind: "message", text: content.slice(0, 16000) }]));
  }
  return events;
}
