import { create } from "zustand";
import type { RemoteCommand, RemoteHost, RemoteRef, RemoteResult } from "../../shared/host-protocol";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useThemeStore } from "../stores/themeStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { applyRemoteEvent, findWorkdesk, firstChat, keepOpen, openRemote, openRemoteChat, type RemoteOpen, type RemoteTab } from "./remoteModel";

type Refused = Extract<RemoteResult, { ok: false }>;

interface RemoteStore {
  hosts: RemoteHost[];
  open: RemoteOpen | null;
  /** The last thing a host refused or didn't answer, until the next try. */
  problem: Refused | null;
  /** Shows a workdesk that lives on another host, in the pane. */
  openWorkdesk: (ref: RemoteRef) => void;
  setTab: (tab: RemoteTab) => void;
  openChat: (terminalId: string) => void;
  openTask: (taskId: string | null) => void;
  openArtifact: (key: string | null) => void;
  /** Asks the host again for what's on screen. */
  refresh: () => void;
  /** Sends a command to the host of the open workdesk. */
  act: (cmd: RemoteCommand) => Promise<boolean>;
  close: () => void;
}

const send = (hostId: string, cmd: RemoteCommand): Promise<RemoteResult> =>
  window.feynest?.hosts?.command(hostId, cmd).catch((): RemoteResult => ({ ok: false, refusal: "failed" })) ?? Promise.resolve({ ok: false, refusal: "unknown_host" });

export const useRemoteStore = create<RemoteStore>((set, get) => {
  /** Reads never fail loudly while the host is only away: the pane says that itself. */
  const read = async (cmd: RemoteCommand) => {
    const open = get().open;
    if (!open || get().hosts.find((h) => h.hostId === open.ref.hostId)?.state !== "online") return;
    const result = await send(open.ref.hostId, cmd);
    if (!result.ok && result.refusal !== "unreachable" && get().open?.ref === open.ref) set({ problem: result });
  };
  return {
    hosts: [],
    open: null,
    problem: null,
    openWorkdesk: (ref) => {
      const found = findWorkdesk(get().hosts, ref);
      if (!found) return;
      // One thing at a time in the pane, as with a file or a page.
      const dock = useChatDockStore.getState();
      if (dock.open && dock.placement === "full") dock.setPlacement("dock");
      useCanvasStore.getState().closeFileEditor();
      useCanvasStore.getState().closeSessionsOverlay();
      useCanvasPageStore.getState().close();
      const chat = firstChat(found.workdesk);
      let open = openRemote(ref, "agents");
      if (chat) open = openRemoteChat(open, chat.terminalId);
      set({ open, problem: null });
      get().refresh();
    },
    setTab: (tab) => {
      const { open } = get();
      if (!open) return;
      set({ open: { ...open, tab, task: null, artifact: null }, problem: null });
      get().refresh();
    },
    openChat: (terminalId) => {
      const { open } = get();
      if (!open) return;
      set({ open: openRemoteChat(open, terminalId), problem: null });
      get().refresh();
    },
    openTask: (taskId) => {
      const { open } = get();
      if (!open) return;
      set({ open: { ...open, tab: "tasks", task: taskId ? { ref: { ...open.ref, entityId: taskId }, detail: null } : null }, problem: null });
      get().refresh();
    },
    openArtifact: (key) => {
      const { open } = get();
      if (!open) return;
      set({ open: { ...open, tab: "artifacts", artifact: key ? { ref: { ...open.ref, entityId: key }, preview: { state: "loading" } } : null }, problem: null });
      get().refresh();
    },
    refresh: () => {
      const { open } = get();
      if (!open) return;
      const { workdeskId } = open.ref;
      if (open.tab === "chat" && open.chat) void read({ type: "open_chat", terminalId: open.chat.ref.entityId });
      if (open.tab === "tasks") {
        void read({ type: "list_tasks", workdeskId });
        if (open.task) void read({ type: "get_task", workdeskId, taskId: open.task.ref.entityId });
      }
      if (open.tab === "artifacts") {
        void read({ type: "list_artifacts", workdeskId });
        if (open.artifact?.preview.state === "loading") {
          void read({ type: "get_artifact_preview", workdeskId, key: open.artifact.ref.entityId, theme: useThemeStore.getState().theme === "light" ? "light" : "dark" });
        }
      }
    },
    act: async (cmd) => {
      const { open } = get();
      if (!open) return false;
      set({ problem: null });
      const result = await send(open.ref.hostId, cmd);
      if (!result.ok && get().open?.ref === open.ref) set({ problem: result });
      return result.ok;
    },
    close: () => set({ open: null, problem: null }),
  };
});

/** Changes when a host is added, removed, wakes or goes to sleep. */
export const hostStatesKey = (s: Pick<RemoteStore, "hosts">): string => s.hosts.map((h) => `${h.hostId}:${h.state}`).sort().join(",");

/** Listens to the hosts, and gives the pane up when something else takes it. Returns what stops it. */
export function startRemoteHosts(): () => void {
  const api = window.feynest?.hosts;
  if (!api) return () => {};
  const took = (hosts: RemoteHost[]) => {
    const { open, hosts: before } = useRemoteStore.getState();
    const next = keepOpen(open, hosts);
    useRemoteStore.setState(next === open ? { hosts } : { hosts, open: next, problem: null });
    if (!next) return;
    // Awake again, or its board moved: what's on screen is asked for afresh.
    const now = hosts.find((h) => h.hostId === next.ref.hostId);
    const was = before.find((h) => h.hostId === next.ref.hostId);
    const counts = (list: RemoteHost[]) => {
      const w = findWorkdesk(list, next.ref)?.workdesk;
      return w ? JSON.stringify([w.taskCounts, w.artifactCount, w.openAsks]) : "";
    };
    const woke = now?.state === "online" && was?.state !== "online";
    if (woke || (next.tab !== "chat" && counts(hosts) !== counts(before))) useRemoteStore.getState().refresh();
  };
  let live = true;
  let heard = false;
  const stops = [
    api.onChange((hosts) => {
      heard = true;
      took(hosts);
    }),
    api.onEvent((hostId, event) =>
      useRemoteStore.setState((s) => {
        const open = applyRemoteEvent(s.open, hostId, event);
        return open === s.open ? s : { open };
      }),
    ),
    useCanvasPageStore.subscribe((s) => s.page && useRemoteStore.getState().open && useRemoteStore.getState().close()),
    useCanvasStore.subscribe((s, p) => s.fileEditorPath && s.fileEditorPath !== p.fileEditorPath && useRemoteStore.getState().close()),
    useWorkdeskViewStore.subscribe((s, p) => (s.openNode !== p.openNode || s.mode !== p.mode) && useRemoteStore.getState().open && useRemoteStore.getState().close()),
  ];
  void api.list().then((hosts) => live && !heard && took(hosts)).catch(() => {});
  return () => {
    live = false;
    for (const stop of stops) stop();
  };
}
