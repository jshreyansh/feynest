/**
 * Pure mappers that shape Mac tasks and artifacts into bounded, path-free
 * summaries and details safe to travel inside the phone's E2EE relay box.
 */

import path from "node:path";
import type { ArtifactSummary } from "../../shared/artifacts";
import type {
  MobileArtifactSummary,
  MobileQuestionAsk,
  MobileScheduleDetail,
  MobileScheduleRun,
  MobileScheduleSummary,
  MobileTaskDetail,
  MobileTaskSummary,
  MobileWorkdeskLink,
  MobileWorkdeskLinkMessage,
  MobileWorkdeskLinkTarget,
} from "../../shared/mobile-protocol";
import { LOOKS_GOOD, taskAskId } from "../../shared/mobile-protocol";
import { describeCronExpression, type ScheduleDefinition, type ScheduleRun } from "../../shared/schedules";
import { columnOf, currentTries, isActive, tryOf, type RequestKind, type Task } from "../../shared/task";
import type { WorkdeskLinkTarget, WorkdeskLinkView, WorkdeskMessageCard } from "../../shared/workdesk-links";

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
      ...(d.proof?.text ? { proofText: clip(d.proof.outdated ? `${d.proof.outdated}. ${d.proof.text}` : d.proof.text, 300) } : {}),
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
      .map((r) => {
        const terminalId = tryOf(task, r.try)?.terminal ?? (r.by.startsWith("terminal:") ? r.by.slice("terminal:".length) : undefined);
        return {
          id: r.id,
          kind: r.kind,
          byName: clip(r.byName || "Agent", 80),
          text: clip(r.text, 600),
          ...(r.why ? { why: clip(r.why, 400) } : {}),
          ...(r.said ? { said: clip(r.said, 600) } : {}),
          ...(terminalId ? { terminalId } : {}),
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
        };
      }),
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
          ...(task.report.verifier && task.report.verifier.state !== "checking"
            ? {
                verifier: {
                  label: clip(task.report.verifier.label || task.report.verifier.cli, 60),
                  summary: clip(task.report.verifier.outdated ? `${task.report.verifier.outdated}. ${task.report.verifier.summary}` : task.report.verifier.summary, 280),
                  passed: task.report.verifier.passed === true && !task.report.verifier.outdated,
                  at: task.report.verifier.at,
                  crossVendor: task.report.verifier.crossVendor === true,
                },
              }
            : {}),
        }
      : null,
    messages: task.messages.slice(-20).map((m) => ({
      id: m.id,
      at: m.at,
      byName: clip(m.byName || "Agent", 80),
      text: clip(m.text, 1_200),
    })),
    ...(task.then?.length
      ? {
          then: task.then.slice(0, 20).map((c) => {
            const extra = c as { outcome?: string; outcomeReason?: string };
            return {
              id: c.id,
              targetHostId: c.target.hostId,
              targetWorkdeskId: c.target.workdeskId,
              targetWorkdeskName: clip(c.target.workdeskName || c.target.workdeskId, 80),
              title: clip(c.title, 200),
              policy: c.policy,
              ...(c.createdTaskRef
                ? {
                    createdTaskId: c.createdTaskRef.taskId,
                    ...(typeof c.createdTaskRef.taskN === "number" ? { createdTaskN: c.createdTaskRef.taskN } : {}),
                    createdTaskStatus: c.createdTaskRef.status,
                  }
                : {}),
              ...(extra.outcome ? { outcome: clip(extra.outcome, 48) } : {}),
              ...(extra.outcomeReason ? { outcomeReason: clip(extra.outcomeReason, 240) } : {}),
            };
          }),
        }
      : {}),
    ...(task.madeFrom?.kind === "task" && task.madeFrom.workdeskId && task.madeFrom.taskId
      ? {
          madeFrom: {
            workdeskId: task.madeFrom.workdeskId,
            workdeskName: clip(task.madeFrom.workdeskName || task.madeFrom.workdeskId, 80),
            taskId: task.madeFrom.taskId,
            label: clip(task.madeFrom.label || task.madeFrom.taskId, 160),
          },
        }
      : {}),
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

/** Only these task request kinds can be answered as `MobileQuestionAsk` cards. `allow` and `stuck` are never task questions. */
const QUESTION_TASK_REQUEST_KINDS: ReadonlySet<RequestKind> = new Set(["decide", "approve", "check"]);

/**
 * Surfaces unanswered Task board requests (`decide` / `approve` / `check`) created
 * by or belonging to a terminal's active tasks as interactive multi-step
 * `MobileQuestionAsk` cards in that chat's attached mobile tray.
 *
 * `allow` (live CLI/chat permission prompt) and `stuck` (stopped/quiet worker) are
 * deliberately excluded: they are NOT task questions (`shared/task.ts` rejects them
 * with "That isn't a question"). Chat-mode permissions travel as real `MobileApprovalAsk`
 * cards from `chatEngine.openAsks()`; PTY permissions and stuck workers render honest
 * status & actions on the task card.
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
      if (!QUESTION_TASK_REQUEST_KINDS.has(r.kind)) return false;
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
        : r.kind === "approve"
          ? [
              { label: "Go ahead", recommended: true },
              { label: "Don't" },
            ]
          : r.kind === "check"
            ? [{ label: LOOKS_GOOD, recommended: true }]
            : null;

      const label = openReqs.length > 1 ? `T-${task.n} · ${i + 1}/${openReqs.length}` : `T-${task.n}`;
      return {
        id: r.id,
        header: label,
        question: r.why ? `${clip(r.text, 500)}\n${clip(r.why, 240)}` : clip(r.text, 600),
        options,
        multiSelect: !!r.multi,
        allowOther: true,
        kind: r.kind === "check" ? ("check" as const) : ("question" as const),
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

export function toMobileWorkdeskLink(view: WorkdeskLinkView): MobileWorkdeskLink {
  return {
    id: view.id,
    partnerHostId: view.partner.hostId,
    partnerWorkdeskId: view.partner.workdeskId,
    partnerName: clip(view.partnerName || view.partner.workdeskId, 80),
    partnerHostName: clip(view.partnerHostName || "This Mac", 80),
    partnerStatus: view.partnerStatus,
    whoCanStart: view.whoCanStart,
    canSend: view.canSend,
    whenAsleep: view.whenAsleep,
    canStartFromHere: view.canStartFromHere,
    canSendFollowupsFromHere: view.canSendFollowupsFromHere,
    createdAt: view.createdAt,
  };
}

export function toMobileWorkdeskLinkTarget(target: WorkdeskLinkTarget): MobileWorkdeskLinkTarget {
  return {
    hostId: target.address.hostId,
    workdeskId: target.address.workdeskId,
    name: clip(target.name || target.address.workdeskId, 80),
    hostName: clip(target.hostName || "This Mac", 80),
    status: target.status,
    linked: target.linked,
    ...(target.linkId ? { linkId: target.linkId } : {}),
  };
}

export function toMobileWorkdeskLinkMessage(card: WorkdeskMessageCard): MobileWorkdeskLinkMessage {
  return {
    id: card.id,
    linkId: card.linkId,
    fromWorkdeskId: card.from.workdeskId,
    fromLabel: clip(card.fromLabel || card.from.workdeskId, 80),
    toHostId: card.to.hostId,
    toWorkdeskId: card.to.workdeskId,
    toLabel: clip(card.toLabel || card.to.workdeskId, 80),
    body: clip(card.body, 4_000),
    status: card.status,
    ...(card.reply ? { reply: clip(card.reply, 4_000) } : {}),
    ...(card.error ? { error: clip(card.error, 300) } : {}),
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}

export function toMobileScheduleRun(run: ScheduleRun): MobileScheduleRun {
  return {
    id: run.id,
    scheduleId: run.scheduleId,
    trigger: run.trigger,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    ...(run.report?.summary ? { summary: clip(run.report.summary, 1_500) } : {}),
    ...(run.report?.findings?.length
      ? { findings: run.report.findings.slice(0, 12).map((f) => clip(f, 300)) }
      : {}),
    ...(run.report?.diffRef ? { diffRef: clip(run.report.diffRef, 120) } : {}),
    ...(run.linkedTaskId ? { linkedTaskId: run.linkedTaskId } : {}),
    ...(run.preflightReason ? { preflightReason: clip(run.preflightReason, 300) } : {}),
    ...(typeof run.ranLateFrom === "number" ? { ranLateFrom: run.ranLateFrom } : {}),
    hasLog: typeof run.logPath === "string" && run.logPath.length > 0,
  };
}

export function toMobileScheduleSummary(def: ScheduleDefinition): MobileScheduleSummary {
  const folderName = def.folder ? clip(path.basename(def.folder), 80) : undefined;
  return {
    id: def.id,
    workdeskId: def.workdeskId,
    title: clip(def.title, 160),
    cron: def.cron,
    cadenceLabel: clip(describeCronExpression(def.cron), 120),
    timezone: def.timezone,
    ...(folderName ? { folderName } : {}),
    agentCli: clip(def.agent.cli, 40),
    ...(def.agent.model ? { agentModel: clip(def.agent.model, 80) } : {}),
    enabled: def.enabled,
    ...(def.pausedReason ? { pausedReason: clip(def.pausedReason, 240) } : {}),
    workspaceMode: def.workspaceMode,
    permissionProfile: def.permissionProfile,
    nextRunAt: def.nextRunAt,
    lastRunAt: def.lastRunAt,
    ...(def.lastRunStatus ? { lastRunStatus: def.lastRunStatus } : {}),
    consecutiveFailures: def.consecutiveFailures,
  };
}

export function toMobileScheduleDetail(def: ScheduleDefinition, runs: ScheduleRun[]): MobileScheduleDetail {
  return {
    ...toMobileScheduleSummary(def),
    prompt: clip(def.prompt, 8_000),
    timeoutMs: def.timeoutMs,
    overlapPolicy: def.overlapPolicy,
    maxConsecutiveFailures: def.maxConsecutiveFailures,
    boardRule: def.boardRule,
    runs: runs.slice(0, 25).map(toMobileScheduleRun),
  };
}
