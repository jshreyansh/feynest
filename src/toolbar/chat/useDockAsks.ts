import { useMemo } from "react";
import { useCanvasRequestStore } from "../../board/canvasRequests";
import { useSecretAskStore } from "../../stores/secretAskStore";
import { useAllBrowserAsks } from "../../browser/browserDriving";
import { useAskStore, useOpenAsksOnStart } from "../../stores/askStore";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { useChatAsks, useManagerChatStore } from "../../stores/managerChatStore";
import { useProjectStore } from "../../stores/projectStore";
import { agentNames, agentsIn } from "../../tasks/agentNames";
import { chatTree, dockAsks, frontAsk, openAsksOf, type DockAsk } from "./dockModel";
import { useTaskTray } from "./TaskTray";
import type { TrayView } from "./taskTrayModel";

/**
 * The agents a chat started, and the ones those started, all the way down.
 * One selector shared by the task tray, job bar, and composer dock (T-114 / T-115).
 */
export function useChatTree(chat: string): ReadonlySet<string> {
  const projects = useProjectStore((s) => s.projects);
  return useMemo(() => {
    const terminals = projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals));
    return chatTree(chat, terminals);
  }, [projects, chat]);
}

/** The workdesk this chat is the manager of, whichever workdesk is on screen; null when it isn't one. */
export function useManagedWorkdesk(chat: string): string | null {
  return useCanvasRegistryStore((s) => s.canvases.find((c) => c.workspaceManagerTerminalId === chat)?.id ?? null);
}

export interface DockAsksView {
  tree: ReadonlySet<string>;
  tray: TrayView;
  asks: DockAsk[];
  front: DockAsk | null;
  names: ReadonlyMap<string, string>;
  types: ReadonlyMap<string, string>;
}

/**
 * Everything waiting on you for one chat: its own asks, its worker tree's asks,
 * its active tasks' asks, and canvas drawing asks, deduplicated and ordered once.
 */
export function useDockAsks(chat: string): DockAsksView {
  useOpenAsksOnStart();
  const projects = useProjectStore((s) => s.projects);
  const chatAsks = useChatAsks();
  const earlyAsks = useManagerChatStore((s) => s.earlyAsks);
  const canvas = useCanvasRequestStore((s) => s.requests);
  const secrets = useSecretAskStore((s) => s.asks);
  const browser = useAllBrowserAsks();
  const managesWorkdesk = useManagedWorkdesk(chat);
  const reading = useAskStore((s) => s.reading[chat]);
  const tree = useChatTree(chat);
  const tray = useTaskTray(chat);

  const { names, types } = useMemo(() => {
    const n = new Map(agentNames(agentsIn(projects)));
    const ty = new Map<string, string>();
    for (const p of projects)
      for (const w of p.worktrees)
        for (const t of w.terminals) {
          ty.set(t.id, t.type);
          if (!n.has(t.id)) n.set(t.id, t.customTitle?.trim() || t.title);
        }
    return { names: n, types: ty };
  }, [projects]);

  const asks = useMemo(
    () =>
      dockAsks({
        chat,
        tree,
        tasks: tray.rows.map((r) => r.task),
        asksOf: (id) => openAsksOf(id, chatAsks[id], earlyAsks[id]),
        canvas,
        browser,
        secrets,
        managesWorkdesk,
      }),
    [chat, tree, tray.rows, chatAsks, earlyAsks, canvas, browser, secrets, managesWorkdesk],
  );

  const front = useMemo(() => frontAsk(asks, reading), [asks, reading]);

  return { tree, tray, asks, front, names, types };
}
