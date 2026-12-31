import { useEffect, useMemo, useState, type ReactNode } from "react";
import { isAgentTerminalType } from "../../shared/agent-adapters";
import type { CuratorReviewItem } from "../../shared/curator";
import type { MemoryNote } from "../../shared/memory";
import { currentTries, isLive, type Task } from "../../shared/task";
import { openFolderTool, workdeskMemoryTool } from "../actions/folderTools";
import { openListedLiveChat, openUsage } from "../actions/openSession";
import { findTerminal } from "../actions/terminalLookup";
import { PickerPopover } from "../agents/AgentPicker";
import { openArtifact } from "../artifacts/artifactActions";
import { useCanvasRequestsByTask } from "../attention/waiting";
import { shownColumn } from "../attention/waitingCount";
import { openNote, useNotes } from "../board/notes";
import { askerName, askHost, showBrowserTile } from "../browser/BrowserAsk";
import { useBrowserDrivingStore } from "../browser/browserDriving";
import { useT } from "../i18n/useT";
import { PebbleIcon } from "../icons/pebbles/PebbleIcon";
import { useAntigravityQuotaStore } from "../stores/antigravityQuotaStore";
import { useArtifacts } from "../stores/artifactsStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useCodexQuotaStore } from "../stores/codexQuotaStore";
import { useProjectStore } from "../stores/projectStore";
import { useQuotaStore } from "../stores/quotaStore";
import { agentNameOf } from "../tasks/agentNames";
import { newTask, openTask } from "../tasks/taskActions";
import { useTasks } from "../tasks/taskStore";
import { useNow } from "../tasks/useNow";
import type { QuotaData } from "../types";
import { chatMark, ChatRow, TerminalRow, useChatRowInfo, useTerminalNames } from "./chatRows";
import { chatOpenedKey, loadChatOpened, saveChatOpened, threadAge } from "./chatListModel";
import { useLiveTree } from "./LiveSessions";
import { treeTerminals } from "./liveSessionsModel";
import { formatNoteAge, loadTouchedNotes } from "./navNotesModel";
import { NavRow, PinGlyph, PlusGlyph } from "./NavParts";
import { orderChats } from "./navListModel";

/**
 * What a right-click on a rail icon shows: the ones that are open, what needs
 * you first, each row taking you there; then the ways to start another and to
 * keep or unpin the icon. Read only while it's shown.
 */

/** The list's foot, for an icon you can start things from. */
export interface RailFoot {
  start: { label: string; run: () => void };
  pin?: { pinned: boolean; toggle: () => void };
}

/** The rail a list opens beside, so it clears the rail's edge. */
export const railOf = (button: HTMLElement): HTMLElement | null => button.closest<HTMLElement>("[data-rail]");

interface CardProps {
  anchor: HTMLElement;
  onClose: (refocus: boolean) => void;
}

function Card({ anchor, title, count, empty, foot, children, onClose }: CardProps & { title: string; count: string; /** Said when there are no rows. */ empty?: string; foot?: RailFoot; children: ReactNode }) {
  const t = useT();
  const act = (run: () => void) => () => {
    onClose(false);
    run();
  };
  return (
    <PickerPopover anchor={anchor} label={title} width={272} beside sideAnchor={railOf(anchor)} role="menu" onClose={onClose}>
      <div className="tc-nl-card">
        <div className="tc-nl-card-head"><b>{title}</b><span>{count}</span></div>
        {empty ? <div className="tc-nl-card-empty">{empty}</div> : children && <div className="tc-nl-card-rows">{children}</div>}
        {foot && (
          <>
            {(children || empty) && <div className="tc-nl-rule" role="separator" />}
            <button type="button" role="menuitem" data-pick="" className="tc-nl-foot" onClick={act(foot.start.run)}><PlusGlyph size={13} />{foot.start.label}</button>
            {foot.pin && (
              <button type="button" role="menuitem" data-pick="" data-quiet="" className="tc-nl-foot" onClick={act(foot.pin.toggle)}>
                <PinGlyph size={13} />{foot.pin.pinned ? t.rl.unpin : t.rl.keep}
              </button>
            )}
          </>
        )}
      </div>
    </PickerPopover>
  );
}

/** The open chats of one agent, as rows: in its list, and above the ways to start another. */
export function OpenChats({ ids, onGo }: { ids: readonly string[]; onGo: () => void }) {
  const { tree } = useLiveTree();
  const info = useChatRowInfo();
  const now = useNow();
  const workdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  const [opened] = useState(loadChatOpened);
  const markOf = (item: { terminalId: string; state: Parameters<typeof chatMark>[0]["state"]; activityAt?: string }) => chatMark(item, opened[chatOpenedKey(workdesk, item.terminalId)]);
  const items = orderChats(treeTerminals(tree).filter((item) => ids.includes(item.terminalId)), markOf);
  return (
    <>
      {items.map((item) => (
        <ChatRow
          key={item.terminalId}
          item={item}
          info={info(item)}
          mark={markOf(item)}
          now={now}
          menuItem
          onClick={() => {
            onGo();
            saveChatOpened({ ...loadChatOpened(), [chatOpenedKey(workdesk, item.terminalId)]: Date.now() });
            openListedLiveChat(item.terminalId);
          }}
        />
      ))}
    </>
  );
}

export function AgentCard({ name, ids, foot, ...card }: CardProps & { name: string; ids: readonly string[]; foot: RailFoot }) {
  const t = useT();
  return (
    <Card {...card} title={name} count={t.rl.open(ids.length)} foot={foot}>
      {ids.length > 0 && <OpenChats ids={ids} onGo={() => card.onClose(false)} />}
    </Card>
  );
}

export function TerminalsCard({ foot, ...card }: CardProps & { foot: RailFoot }) {
  const t = useT();
  const { tree } = useLiveTree();
  const projects = useProjectStore((s) => s.projects);
  const items = useMemo(() => {
    const types = new Map(projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals.map((term) => [term.id, term.type] as const))));
    return treeTerminals(tree).filter((item) => !isAgentTerminalType(types.get(item.terminalId) ?? ""));
  }, [tree, projects]);
  const names = useTerminalNames(items);
  const severalFolders = new Set(items.map((item) => item.projectId)).size > 1;
  return (
    <Card {...card} title={t.rl.terminals} count={t.rl.open(items.length)} foot={foot}>
      {items.length > 0 && items.map((item) => (
        <TerminalRow
          key={item.terminalId}
          item={item}
          name={names.get(item.terminalId) ?? item.title}
          place={severalFolders ? item.projectName : undefined}
          menuItem
          onClick={() => {
            card.onClose(false);
            openListedLiveChat(item.terminalId);
          }}
        />
      ))}
    </Card>
  );
}

export function BrowsersCard({ foot, ...card }: CardProps & { foot: RailFoot }) {
  const t = useT();
  const cards = useBrowserCardStore((s) => s.cards);
  const driving = useBrowserDrivingStore((s) => s.byCard);
  const markOf = (id: string) => (driving[id]?.asks.length ? "need" : driving[id]?.driver ? "run" : null);
  const list = orderChats(Object.values(cards).map((c) => ({ id: c.id, url: c.url, title: c.title, favicon: c.favicon })), (c) => markOf(c.id));
  return (
    <Card {...card} title={t.rl.browsers} count={t.rl.open(list.length)} foot={foot}>
      {list.length > 0 && list.map((c) => {
        const mark = markOf(c.id);
        const driver = driving[c.id]?.driver;
        const host = askHost(c.url);
        return (
          <NavRow
            key={c.id}
            menuItem
            icon={c.favicon ? <img src={c.favicon} alt="" className="h-4 w-4 rounded-[3px] object-contain" /> : <PebbleIcon name="browser" size={16} />}
            name={c.title || host}
            title={c.url}
            mark={mark}
            ask={mark === "need"}
            line={mark === "need" ? t.rl.needsOk : driver ? t.rl.using(askerName(driver, t)) : c.title ? host : null}
            onClick={() => {
              card.onClose(false);
              showBrowserTile(c.id);
            }}
          />
        );
      })}
    </Card>
  );
}

export function NotesCard({ foot, ...card }: CardProps & { foot: RailFoot }) {
  const t = useT();
  const notes = useNotes();
  const workdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  const [touched] = useState(() => loadTouchedNotes(workdesk));
  const list = [...notes].sort((a, b) => (touched[b.id] ?? 0) - (touched[a.id] ?? 0));
  return (
    <Card {...card} title={t.rl.notes} count={t.rl.notesHere(list.length)} foot={foot}>
      {list.length > 0 && list.map((note) => (
        <NavRow
          key={note.id}
          menuItem
          icon={<PebbleIcon name="note" size={16} />}
          name={note.title}
          title={note.title}
          right={<span>{formatNoteAge(touched[note.id] ?? null)}</span>}
          onClick={() => {
            card.onClose(false);
            openNote(note.id);
          }}
        />
      ))}
    </Card>
  );
}

/** Who's on a task now, by its tile's name. */
function workingOn(task: Task): string | null {
  for (const attempt of currentTries(task)) {
    if (!isLive(attempt.state) || !attempt.terminal) continue;
    const found = findTerminal(attempt.terminal);
    if (found) return agentNameOf(found.terminal);
  }
  return null;
}

/** Tasks that wait for you or are being worked on. */
export function TasksCard({ foot, ...card }: CardProps & { foot?: RailFoot }) {
  const t = useT();
  const tasks = useTasks();
  const { byTask } = useCanvasRequestsByTask(tasks);
  const shown = tasks.map((task) => ({ task, column: shownColumn(task, byTask.has(task.id)) }));
  const needs = shown.filter((x) => x.column === "needs");
  const working = shown.filter((x) => x.column === "working");
  const list = [...needs, ...working];
  return (
    <Card
      {...card}
      title={t.rl.tasks}
      count={needs.length > 0 ? t.chat_sessions_needs_you(needs.length) : working.length > 0 ? t.rl.moving(working.length) : ""}
      empty={list.length === 0 ? t.rl.noTasks : undefined}
      foot={foot ?? { start: { label: t.rl.newTask, run: () => newTask() } }}
    >
      {list.map(({ task, column }) => {
        const request = task.requests.find((r) => !r.answer);
        const ask = request?.kind === "check" ? t.tb.check : request?.text;
        const agent = workingOn(task);
        return (
          <NavRow
            key={task.id}
            menuItem
            icon={<PebbleIcon name="task" size={16} />}
            name={task.title}
            title={`T-${task.n} · ${task.title}`}
            mark={column === "needs" ? "need" : agent ? "run" : null}
            lead
            ask={column === "needs"}
            line={column === "needs" ? ask || t.rl.waitingForYou : agent ? t.rl.onIt(agent) : null}
            onClick={() => {
              card.onClose(false);
              openTask(task.id);
            }}
          />
        );
      })}
    </Card>
  );
}

/** Notes agents want kept, and changes the curator suggests, that wait for your OK. */
export function MemoryCard(card: CardProps) {
  const t = useT();
  const workdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  const [found, setFound] = useState<{ notes: MemoryNote[]; suggestions: CuratorReviewItem[] } | null>(null);
  useEffect(() => {
    let live = true;
    const notes = window.feynest?.memory?.view({ workdeskId: workdesk });
    const reviews = window.feynest?.curator?.reviews(workdesk);
    void Promise.allSettled([notes, reviews]).then(([a, b]) => {
      for (const r of [a, b]) if (r.status === "rejected") console.error("[rail] couldn't read what memory has waiting:", r.reason);
      if (!live) return;
      setFound({
        notes: a.status === "fulfilled" ? (a.value?.pending ?? []) : [],
        suggestions: b.status === "fulfilled" ? (b.value?.items.filter((item) => item.state === "held") ?? []) : [],
      });
    });
    return () => {
      live = false;
    };
  }, [workdesk]);
  const rows = found ? [
    ...found.notes.map((note) => ({ key: `note:${note.scope}:${note.name}`, note })),
    ...found.suggestions.map((note) => ({ key: `curator:${note.batch}:${note.item}`, note })),
  ] : [];
  return (
    <Card {...card} title={t.rl.memory} count={found ? t.rl.toApprove(rows.length) : ""} empty={found && rows.length === 0 ? t.rl.noPending : undefined}>
      {rows.length > 0 && rows.map(({ key, note }) => (
        <NavRow
          key={key}
          menuItem
          icon={<PebbleIcon name="memory" size={16} />}
          name={note.description || note.name}
          title={note.description || note.name}
          mark="need"
          line={t.rl.scope[note.scope]}
          onClick={() => {
            card.onClose(false);
            openFolderTool(workdeskMemoryTool(workdesk));
          }}
        />
      ))}
    </Card>
  );
}

const ARTIFACTS_SHOWN = 8;

export function ArtifactsCard(card: CardProps) {
  const t = useT();
  const workdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  const { list, loaded } = useArtifacts(workdesk);
  const now = useNow();
  const latest = [...list].sort((a, b) => b.modified - a.modified).slice(0, ARTIFACTS_SHOWN);
  return (
    <Card {...card} title={t.rl.artifacts} count={latest.length > 0 ? t.rl.latest : ""} empty={loaded && latest.length === 0 ? t.rl.noArtifacts : undefined}>
      {latest.length > 0 && latest.map((artifact) => (
        <NavRow
          key={artifact.key}
          menuItem
          icon={<PebbleIcon name="artifacts" size={16} />}
          name={artifact.manifest.title}
          title={artifact.manifest.title}
          right={<span>{threadAge(new Date(artifact.modified).toISOString(), now)}</span>}
          onClick={() => {
            card.onClose(false);
            openArtifact(artifact);
          }}
        />
      ))}
    </Card>
  );
}

/** From here a limit is close enough to stand out. */
const HIGH = 0.8;
/** Read this recently, a limit isn't asked for again. */
const FRESH_MS = 60_000;

function Limit({ name, quota, onPick }: { name: string; quota: QuotaData; onPick: () => void }) {
  const t = useT();
  const used = Math.max(0, Math.min(1, quota.fiveHour.utilization));
  const resets = Date.parse(quota.fiveHour.resetsAt);
  return (
    <button type="button" role="menuitem" data-pick="" className="tc-nl-limit" onClick={onPick}>
      <span>
        <span>{name}</span>
        <span className="tabular-nums">
          {Math.round(used * 100)}%{" "}
          {Number.isFinite(resets) && resets > Date.now() && <small>{t.rl.resets(new Date(resets).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}</small>}
        </span>
      </span>
      <i aria-hidden="true"><i data-level={used >= HIGH ? "high" : undefined} style={{ width: `${used * 100}%` }} /></i>
    </button>
  );
}

/** How much of each sign-in's 5-hour limit is used. */
export function UsageCard(card: CardProps) {
  const t = useT();
  const claude = useQuotaStore((s) => s.quota);
  const codex = useCodexQuotaStore((s) => s.quota);
  const groups = useAntigravityQuotaStore((s) => s.groups);
  const loading = [useQuotaStore((s) => s.loading), useCodexQuotaStore((s) => s.loading), useAntigravityQuotaStore((s) => s.loading)].some(Boolean);
  useEffect(() => {
    const stale = (quota: QuotaData | null | undefined) => !quota || Date.now() - quota.fetchedAt > FRESH_MS;
    useQuotaStore.getState().nudge();
    if (stale(useCodexQuotaStore.getState().quota)) void useCodexQuotaStore.getState().fetch();
    if (stale(useAntigravityQuotaStore.getState().groups?.[0]?.quota)) void useAntigravityQuotaStore.getState().fetch();
  }, []);
  // Antigravity has a limit for each group of models; the fullest stops you first.
  const antigravity = groups?.map((g) => g.quota).sort((a, b) => b.fiveHour.utilization - a.fiveHour.utilization)[0] ?? null;
  const rows = ([["Claude", claude], ["Codex", codex], ["Antigravity", antigravity]] as const).filter((r): r is readonly [typeof r[0], QuotaData] => r[1] !== null);
  return (
    <Card {...card} title={t.rl.usage} count={rows.length > 0 ? t.rl.fiveHour : ""} empty={rows.length === 0 ? (loading ? t.rl.readingLimits : t.rl.noLimits) : undefined}>
      {rows.length > 0 && rows.map(([name, quota]) => (
        <Limit key={name} name={name} quota={quota} onPick={() => {
          card.onClose(false);
          openUsage();
        }} />
      ))}
    </Card>
  );
}
