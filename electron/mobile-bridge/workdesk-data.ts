/**
 * Pure mappers that shape Mac tasks and artifacts into bounded, path-free
 * summaries and details safe to travel inside the phone's E2EE relay box.
 */

import type { ArtifactSummary } from "../../shared/artifacts";
import type { MobileArtifactSummary, MobileQuestionAsk, MobileTaskDetail, MobileTaskSummary } from "../../shared/mobile-protocol";
import { columnOf, currentTries, isActive, type Task } from "../../shared/task";

function clip(text: string, max: number): string {
  const s = text.trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function toMobileTaskSummary(task: Task): MobileTaskSummary {
  const col = columnOf(task);
  const partsDone = task.parts.filter((p) => p.state === "done").length;
  const doneWhenChecked = task.doneWhen.filter((d) => d.proof && d.proof.src !== "no").length;
  const openRequests = task.requests.filter((r) => !r.answer).length;
  const activeTries = task.tries.filter((tr) => isActive(tr.state));
  const activeAgents = [...new Set(activeTries.map((tr) => tr.name).filter(Boolean))];
  const ownerTry = activeTries[activeTries.length - 1] ?? task.tries[task.tries.length - 1];
  const openReq = task.requests.find((r) => !r.answer);
  const activePart = task.parts.find((p) => p.state === "doing");
  const statusSummary = openReq
    ? clip(openReq.text, 160)
    : activePart
      ? clip(activePart.text, 160)
      : task.report?.summary
        ? clip(task.report.summary, 160)
        : undefined;
  const bodyPreview = task.body?.trim() ? clip(task.body.replace(/\s+/g, " "), 240) : undefined;
  return {
    id: task.id,
    n: task.n,
    workdeskId: task.workdesk,
    title: clip(task.title, 200),
    ...(bodyPreview ? { bodyPreview } : {}),
    column: col,
    priority: task.priority,
    kind: task.kind,
    partsDone,
    partsTotal: task.parts.length,
    doneWhenTotal: task.doneWhen.length,
    doneWhenChecked,
    openRequests,
    activeAgents: activeAgents.slice(0, 6),
    ...(ownerTry?.terminal ? { ownerTerminalId: ownerTry.terminal } : {}),
    ...(ownerTry?.name ? { ownerName: clip(ownerTry.name, 80) } : {}),
    ...(statusSummary ? { statusSummary } : {}),
    ...(task.created ? { createdAt: task.created } : {}),
    updatedAt: task.updated,
  };
}

export function toMobileTaskDetail(task: Task): MobileTaskDetail {
  const summary = toMobileTaskSummary(task);
  return {
    ...summary,
    body: clip(task.body || "", 16_000),
    leaveAlone: clip(task.leaveAlone || "", 2_000),
    doneWhen: task.doneWhen.slice(0, 40).map((d) => ({
      id: d.id,
      text: clip(d.text, 400),
      checked: !!d.proof && d.proof.src !== "no",
      ...(d.proof?.text ? { proofText: clip(d.proof.text, 300) } : {}),
      ...(d.proof?.src ? { src: d.proof.src } : {}),
    })),
    parts: task.parts.slice(0, 40).map((p) => ({
      id: p.id,
      text: clip(p.text, 300),
      state: p.state,
    })),
    requests: task.requests
      .filter((r) => !r.answer)
      .slice(0, 20)
      .map((r) => ({
        id: r.id,
        kind: r.kind,
        byName: clip(r.byName || "Agent", 80),
        text: clip(r.text, 600),
        ...(r.why ? { why: clip(r.why, 400) } : {}),
        at: r.at,
        ...(r.multi ? { multi: true } : {}),
        ...(r.options?.length
          ? {
              options: r.options.slice(0, 8).map((o) => ({
                label: clip(o.label, 160),
                ...(o.detail ? { detail: clip(o.detail, 240) } : {}),
                ...(o.recommended ? { recommended: true } : {}),
              })),
            }
          : {}),
      })),
    decisions: task.decisions.slice(-20).map((d) => ({
      id: d.id,
      text: clip(d.text, 300),
      answer: clip(d.answer, 300),
      at: d.at,
    })),
    report: task.report
      ? {
          summary: clip(task.report.summary, 4_000),
          ...(task.report.left ? { left: clip(task.report.left, 1_500) } : {}),
          at: task.report.at,
          byName: clip(task.report.byName || "Agent", 80),
          reasons: task.report.reasons.slice(0, 8).map((r) => clip(r, 240)),
          files: task.report.files.slice(0, 40).map((f) => ({ path: clip(f.path, 240), kind: f.kind })),
        }
      : null,
    messages: task.messages.slice(-20).map((m) => ({
      id: m.id,
      at: m.at,
      byName: clip(m.byName || "Agent", 80),
      text: clip(m.text, 1_200),
    })),
  };
}

export function sortMobileTasks(tasks: MobileTaskSummary[]): MobileTaskSummary[] {
  const rank: Record<string, number> = { needs: 0, working: 1, next: 2, later: 3, done: 4, dropped: 5 };
  return [...tasks].sort((a, b) => {
    const r = (rank[a.column] ?? 9) - (rank[b.column] ?? 9);
    if (r !== 0) return r;
    return (b.updatedAt || "").localeCompare(a.updatedAt || "");
  });
}

export function toMobileArtifactSummary(workdeskId: string, item: ArtifactSummary): MobileArtifactSummary {
  const published = item.manifest.published as { url?: unknown } | undefined;
  const publishedUrl =
    published && typeof published.url === "string" && /^https:\/\//.test(published.url) ? published.url : undefined;
  const placeLabel =
    item.place.kind === "folder"
      ? item.place.branch
        ? `${item.place.label} · ${item.place.branch}`
        : item.place.label
      : "Workdesk";
  return {
    key: item.key,
    id: item.manifest.id,
    workdeskId,
    title: clip(item.manifest.title, 140),
    kind: item.manifest.kind,
    version: item.manifest.version,
    ...(item.modified ? { updatedAt: new Date(item.modified).toISOString() } : {}),
    placeLabel: clip(placeLabel, 80),
    hasThumbnail: !!item.thumbnail,
    ...(publishedUrl ? { publishedUrl } : {}),
  };
}

const TASK_ASK_PREFIX = "taskreq:";

export function taskAskId(workdeskId: string, taskId: string): string {
  return `${TASK_ASK_PREFIX}${encodeURIComponent(workdeskId)}:${encodeURIComponent(taskId)}`;
}

export function parseTaskAskId(requestId: string): { workdeskId: string; taskId: string } | null {
  if (!requestId.startsWith(TASK_ASK_PREFIX)) return null;
  const rest = requestId.slice(TASK_ASK_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  try {
    const workdeskId = decodeURIComponent(rest.slice(0, sep));
    const taskId = decodeURIComponent(rest.slice(sep + 1));
    if (!workdeskId || !taskId) return null;
    return { workdeskId, taskId };
  } catch {
    return null;
  }
}

/**
 * Surfaces unanswered Task board requests (`ask_user` / `ask_approval`) created
 * by or belonging to a terminal's active tasks as interactive multi-step
 * `MobileQuestionAsk` cards in that chat's attached mobile tray.
 */
export function taskAsksForTerminal(tasks: readonly Task[], terminalId: string): MobileQuestionAsk[] {
  const actor = `terminal:${terminalId}`;
  const out: MobileQuestionAsk[] = [];

  for (const task of tasks) {
    if (task.closed) continue;
    const tries = currentTries(task);
    const terminalTryIds = new Set(tries.filter((t) => t.terminal === terminalId).map((t) => t.id));
    const onTask = terminalTryIds.size > 0 || tries.some((t) => t.by === actor);

    const openReqs = task.requests.filter((r) => {
      if (r.answer) return false;
      if (r.by === actor) return true;
      if (r.try && terminalTryIds.has(r.try)) return true;
      return onTask;
    });
    if (openReqs.length === 0) continue;

    const questions = openReqs.slice(0, 12).map((r, i) => {
      const options = r.options?.length
        ? r.options.slice(0, 8).map((o) => ({
            label: clip(o.label, 160),
            ...(o.detail ? { description: clip(o.detail, 240) } : {}),
            ...(o.recommended ? { recommended: true } : {}),
          }))
        : r.kind === "approve" || r.kind === "allow"
          ? [
              { label: "Go ahead", recommended: true },
              { label: "Don't" },
            ]
          : null;

      const label = openReqs.length > 1 ? `T-${task.n} · ${i + 1}/${openReqs.length}` : `T-${task.n}`;
      return {
        id: r.id,
        header: label,
        question: r.why ? `${clip(r.text, 500)}\n${clip(r.why, 240)}` : clip(r.text, 600),
        options,
        multiSelect: !!r.multi,
        allowOther: true,
      };
    });

    out.push({
      kind: "question",
      terminalId,
      requestId: taskAskId(task.workdesk, task.id),
      at: openReqs[0].at,
      questions,
      secret: false,
    });
  }

  return out;
}
