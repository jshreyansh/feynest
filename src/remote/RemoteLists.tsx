import { useState } from "react";
import type { RemoteHost } from "../../shared/host-protocol";
import type { MobileSpawnableAgent, MobileTaskSummary, MobileThread, MobileWorkdesk } from "../../shared/mobile-protocol";
import { COLUMNS, type Column } from "../../shared/task";
import { Button, Dropdown, EmptyState, ListRow, SectionHeader, StatusChip, TextArea, TextInput } from "../components/ui/parts";
import { useT } from "../i18n/useT";
import { agentIcon } from "../toolbar/agentIcons";
import { asksIn, canThere, type RemoteOpen } from "./remoteModel";
import { Question } from "./RemoteAsks";
import { RemoteMarkdown } from "./RemoteThread";
import { useRemoteStore } from "./remoteStore";

const act = (...args: Parameters<ReturnType<typeof useRemoteStore.getState>["act"]>) => useRemoteStore.getState().act(...args);
const AGENTS: { value: MobileSpawnableAgent; label: string }[] = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "opencode", label: "OpenCode" },
  { value: "antigravity", label: "Antigravity" },
];

/** Its agents: pick one to read and steer it, or start another in one of its folders. */
export function RemoteAgents({ host, workdesk }: { host: RemoteHost; workdesk: MobileWorkdesk }) {
  const t = useT();
  const [agent, setAgent] = useState<MobileSpawnableAgent>("claude");
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const folderId = workdesk.folders.find((f) => f.folderId === folder)?.folderId ?? (workdesk.folders.find((f) => f.isPrimary) ?? workdesk.folders[0])?.folderId;
  const status = (th: MobileThread) => {
    const asks = asksIn(host, workdesk, th.terminalId).length;
    if (asks) return <StatusChip tone="ask">{t.rh.waiting(asks)}</StatusChip>;
    if (th.busy) return <StatusChip tone="live">{t.rh.working}</StatusChip>;
    return <span className="tc-meta">{th.running ? t.rh.idle : t.rh.closed}</span>;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-3">
      {workdesk.threads.length === 0 && <EmptyState>{t.rh.noAgents}</EmptyState>}
      {workdesk.threads.map((th) => {
        const icon = agentIcon(th.agent);
        return (
          <ListRow
            key={th.terminalId}
            icon={icon ? <img src={icon} alt="" width={16} height={16} /> : undefined}
            title={th.name}
            meta={[th.terminalId === workdesk.managerId || th.isManager ? t.rh.manager : null, th.folderName].filter(Boolean).join(" · ") || undefined}
            trailing={status(th)}
            onClick={() => useRemoteStore.getState().openChat(th.terminalId)}
          />
        );
      })}
      {folderId && host.grants.includes("drive") && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--divider)] px-4 pt-3">
          <span className="tc-meta mr-auto">{t.rh.newAgent}</span>
          <Dropdown label={t.rh.agent} value={agent} options={AGENTS} onChange={setAgent} />
          {workdesk.folders.length > 1 && (
            <Dropdown label={t.rh.folder} value={folderId} options={workdesk.folders.map((f) => ({ value: f.folderId, label: f.worktreeName && !f.isPrimary ? `${f.projectName} / ${f.worktreeName}` : f.projectName }))} onChange={setFolder} />
          )}
          <Button
            size="sm"
            tone="primary"
            disabled={busy || !canThere(host, "drive")}
            onClick={() => {
              setBusy(true);
              void act({ type: "spawn_agent", workdeskId: workdesk.workdeskId, folderId, agent }).finally(() => setBusy(false));
            }}
          >
            {t.rh.start}
          </Button>
        </div>
      )}
    </div>
  );
}

const isColumn = (c: string): c is Column => (COLUMNS as readonly string[]).includes(c);
/** What waits for you first, as the board counts it. */
const ORDER: readonly Column[] = ["needs", "working", "next", "later", "done"];

export function RemoteTasks({ host, workdesk, open }: { host: RemoteHost; workdesk: MobileWorkdesk; open: RemoteOpen }) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const may = canThere(host, "drive");
  if (open.task) return <RemoteTask key={open.task.ref.entityId} host={host} workdesk={workdesk} open={open} />;
  const add = () => {
    const text = title.trim();
    if (!text || !may || busy) return;
    setBusy(true);
    void act({ type: "create_task", workdeskId: workdesk.workdeskId, title: text })
      .then((ok) => {
        if (!ok) return;
        setTitle("");
        useRemoteStore.getState().refresh();
      })
      .finally(() => setBusy(false));
  };
  const row = (task: MobileTaskSummary) => (
    <ListRow
      key={task.id}
      title={task.title}
      meta={[`T-${task.n}`, task.partsTotal ? t.rh.parts(task.partsDone, task.partsTotal) : null, task.ownerName].filter(Boolean).join(" · ")}
      trailing={task.openRequests > 0 ? <StatusChip tone="ask">{t.rh.waiting(task.openRequests)}</StatusChip> : undefined}
      onClick={() => useRemoteStore.getState().openTask(task.id)}
    />
  );
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        {open.tasks === null ? (
          <EmptyState>{host.state === "online" ? t.rh.loading : ""}</EmptyState>
        ) : open.tasks.length === 0 ? (
          <EmptyState>{t.rh.noTasks}</EmptyState>
        ) : (
          ORDER.map((column) => {
            const tasks = open.tasks!.filter((x) => x.column === column);
            return tasks.length ? (
              <section key={column} className="mb-2">
                <SectionHeader label={t.tb.columns[column]} count={tasks.length} />
                {tasks.map(row)}
              </section>
            ) : null;
          })
        )}
      </div>
      {host.grants.includes("drive") && (
        <div className="flex shrink-0 items-center gap-2 border-t border-[var(--divider)] px-4 py-3">
          <TextInput
            className="min-w-0 flex-1"
            value={title}
            maxLength={200}
            disabled={!may}
            placeholder={t.rh.newTask}
            aria-label={t.rh.newTask}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") return;
              e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing) add();
            }}
          />
          <Button size="sm" tone="primary" disabled={!may || busy || !title.trim()} onClick={add}>
            {t.rh.addTask}
          </Button>
        </div>
      )}
    </>
  );
}

function RemoteTask({ host, workdesk, open }: { host: RemoteHost; workdesk: MobileWorkdesk; open: RemoteOpen }) {
  const t = useT();
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const task = open.task?.detail;
  const may = canThere(host, "drive") && !busy;
  if (!task) return <EmptyState>{host.state === "online" ? t.rh.loading : ""}</EmptyState>;
  const at = { workdeskId: workdesk.workdeskId, taskId: task.id };
  const run = async (cmd: Parameters<typeof act>[0]) => {
    setBusy(true);
    const ok = await act(cmd);
    setBusy(false);
    if (ok) useRemoteStore.getState().refresh();
    return ok;
  };
  const done = task.column === "done";
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto flex max-w-[720px] flex-col gap-3">
          <div className="flex items-center gap-2">
            <span className="tc-meta">T-{task.n}</span>
            {isColumn(task.column) && <StatusChip tone={task.column === "needs" ? "ask" : task.column === "working" ? "live" : task.column === "done" ? "ok" : "neutral"}>{t.tb.columns[task.column]}</StatusChip>}
            {task.partsTotal > 0 && <span className="tc-meta">{t.rh.parts(task.partsDone, task.partsTotal)}</span>}
          </div>
          <h2 className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">{task.title}</h2>
          {task.body && <RemoteMarkdown text={task.body} />}
          {task.doneWhen.length > 0 && (
            <section className="flex flex-col gap-1">
              <span className="tc-eyebrow">{t.rh.doneWhen}</span>
              {task.doneWhen.map((line) => (
                <span key={line.id} className="tc-body-sm flex gap-2 text-[var(--text-secondary)]">
                  <span className={line.checked ? "text-[var(--status-ok-ink)]" : "text-[var(--text-muted)]"} aria-hidden="true">
                    {line.checked ? "✓" : "○"}
                  </span>
                  {line.text}
                </span>
              ))}
            </section>
          )}
          {task.report && (
            <section className="flex flex-col gap-1">
              <span className="tc-eyebrow">{t.rh.report}</span>
              <RemoteMarkdown text={task.report.summary} />
            </section>
          )}
          {task.messages.map((m) => (
            <div key={m.id} className="flex flex-col gap-0.5">
              <span className="tc-meta">{m.byName}</span>
              <RemoteMarkdown text={m.text} />
            </div>
          ))}
        </div>
      </div>
      {task.requests.length > 0 && (
        <div className="flex max-h-[50%] shrink-0 flex-col gap-2 overflow-y-auto border-t border-[var(--divider)] px-4 py-3">
          {task.requests.map((r) => (
            <Question
              key={r.id}
              host={host}
              ask={{
                kind: "question",
                terminalId: "",
                requestId: r.id,
                at: r.at,
                secret: false,
                questions: [{ id: r.id, header: r.byName, question: r.text, options: r.options?.map((o) => ({ label: o.label, ...(o.detail ? { description: o.detail } : {}) })) ?? null, multiSelect: !!r.multi, allowOther: true, ...(r.kind === "check" ? { kind: "check" as const } : {}) }],
              }}
              submit={(answers) => run({ type: "answer_task_request", ...at, requestId: r.id, text: answers[r.id].join(", "), via: "tap" })}
            />
          ))}
        </div>
      )}
      {host.grants.includes("drive") && (
        <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--divider)] px-4 py-3">
          <TextArea rows={2} value={reply} maxLength={20_000} disabled={!may} placeholder={t.rh.reply} aria-label={t.rh.reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()} />
          <div className="flex justify-end gap-2">
            <Button size="sm" disabled={!may} onClick={() => void run({ type: "complete_task", ...at, done: !done })}>
              {done ? t.rh.reopen : t.rh.markDone}
            </Button>
            {(task.column === "next" || task.column === "later") && (
              <Button size="sm" disabled={!may} onClick={() => void run({ type: "start_task", ...at })}>
                {t.rh.startTask}
              </Button>
            )}
            <Button size="sm" tone="primary" disabled={!may || !reply.trim()} onClick={() => void run({ type: "reply_task", ...at, text: reply.trim(), via: "typed" }).then((ok) => ok && setReply(""))}>
              {t.rh.reply}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

export function RemoteArtifacts({ host, open }: { host: RemoteHost; open: RemoteOpen }) {
  const t = useT();
  if (open.artifact) {
    const { preview } = open.artifact;
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {preview.state === "loading" ? (
          <EmptyState>{host.state === "online" ? t.rh.loading : ""}</EmptyState>
        ) : preview.state === "missing" ? (
          <EmptyState>{t.rh.noPreview(host.name)}</EmptyState>
        ) : (
          <div className="mx-auto flex max-w-[960px] flex-col gap-4">
            {preview.image && <img src={preview.image} alt="" className="w-full rounded-[var(--radius-card)] border border-[var(--divider)]" />}
            {preview.markdown && <RemoteMarkdown text={preview.markdown} />}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto py-2">
      {open.artifacts === null ? (
        <EmptyState>{host.state === "online" ? t.rh.loading : ""}</EmptyState>
      ) : open.artifacts.length === 0 ? (
        <EmptyState>{t.rh.noArtifacts}</EmptyState>
      ) : (
        open.artifacts.map((a) => <ListRow key={a.key} title={a.title} meta={[a.kind, a.placeLabel, `v${a.version}`].filter(Boolean).join(" · ")} onClick={() => useRemoteStore.getState().openArtifact(a.key)} />)
      )}
    </div>
  );
}
