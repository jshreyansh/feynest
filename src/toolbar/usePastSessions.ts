import { useEffect, useMemo, useRef, useState } from "react";
import { shouldRefreshHistorySection } from "../components/historySectionModel";
import { loadHiddenSessions } from "../components/SessionsPanel";
import type { ChatHistoryEntry } from "./chatHistoryModel";

const PAGE_SIZE = 250;
const LOAD_MORE_SIZE = 100;

/** Finished sessions in this workdesk's folders, from the main process's session index. */
export function usePastSessions(dirs: string[]): {
  entries: ChatHistoryEntry[];
  remaining: number;
  loadingMore: boolean;
  loadMore: () => void;
} {
  const [entries, setEntries] = useState<ChatHistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [version, setVersion] = useState(0);
  const [hidden, setHidden] = useState<Set<string>>(() => loadHiddenSessions());
  const key = JSON.stringify(dirs);
  const generation = useRef(0);
  const pending = useRef(false);
  const offsetRef = useRef(0);
  const ready = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirsRef = useRef(dirs);
  dirsRef.current = dirs;

  useEffect(() => {
    const request = ++generation.current;
    pending.current = false;
    ready.current = false;
    offsetRef.current = 0;
    setLoadingMore(false);
    setEntries([]);
    setTotal(0);
    const api = window.feynest?.search?.listSessionsPage;
    if (!api || dirs.length === 0) {
      setEntries([]);
      setTotal(0);
      return;
    }
    let cancelled = false;
    void api(dirs, { limit: PAGE_SIZE, offset: 0 })
      .then((page) => {
        if (!cancelled && request === generation.current) {
          offsetRef.current = page.entries.length;
          ready.current = true;
          setEntries(page.entries as ChatHistoryEntry[]);
          setTotal(typeof page.total === "number" ? page.total : page.entries.length);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.warn("Could not load session history", error);
          setEntries([]);
          setTotal(0);
        }
      });
    return () => {
      cancelled = true;
      generation.current++;
    };
  }, [key, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = () => {
    const api = window.feynest?.search?.listSessionsPage;
    if (!api || !ready.current || pending.current || dirsRef.current.length === 0 || offsetRef.current >= total) return;
    const request = generation.current;
    // A ref locks immediately, including two clicks before React commits state.
    pending.current = true;
    setLoadingMore(true);
    const offset = offsetRef.current;
    void api(dirsRef.current, { limit: LOAD_MORE_SIZE, offset })
      .then((page) => {
        if (request !== generation.current) return;
        // Advance by rows consumed, even when an index update overlaps a page.
        offsetRef.current = offset + page.entries.length;
        setEntries((prev) => {
          const seen = new Set(prev.map((e) => e.sessionId));
          const added = (page.entries as ChatHistoryEntry[]).filter((e) => {
            if (seen.has(e.sessionId)) return false;
            seen.add(e.sessionId);
            return true;
          });
          return [...prev, ...added];
        });
        setTotal(page.entries.length === 0 ? offset : page.total);
      })
      .catch((error: unknown) => {
        if (request === generation.current) console.warn("Could not load more sessions", error);
      })
      .finally(() => {
        if (request !== generation.current) return;
        pending.current = false;
        setLoadingMore(false);
      });
  };

  // New activity in one of these folders refreshes the list.
  useEffect(() => {
    if (!window.feynest?.sessions?.onHistoryChanged) return;
    const off = window.feynest.sessions.onHistoryChanged((payload) => {
      if (!shouldRefreshHistorySection(dirs, payload.projectDirs)) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setVersion((v) => v + 1), 150);
    });
    return () => {
      off();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // A session hidden from the reader's menu leaves the list too.
  useEffect(() => {
    const reload = () => setHidden(loadHiddenSessions());
    window.addEventListener("feynest:history-hidden", reload);
    return () => window.removeEventListener("feynest:history-hidden", reload);
  }, []);

  const visible = useMemo(() => entries.filter((e) => !hidden.has(e.sessionId)), [entries, hidden]);
  const remaining = Math.max(0, total - offsetRef.current);
  return { entries: visible, remaining, loadingMore, loadMore };
}

