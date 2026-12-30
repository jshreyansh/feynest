import { useCallback, useEffect, useRef } from "react";
import { parseDiff, type FileInfo } from "../utils/diffParser";
import {
  EMPTY_DIFF_CACHE,
  useLeftPanelRepoStore,
} from "../stores/leftPanelRepoStore";

export interface RawWorktreeDiffPayload {
  diff: string;
  files: FileInfo[];
}

export interface DiffRefreshScheduler {
  trigger: () => void;
  dispose: () => void;
  isInFlight: () => boolean;
  hasQueued: () => boolean;
}

/**
 * Coalesces rapid diff refresh requests for a single worktree so at most one
 * fetch is in flight and at most one follow-up fetch is queued behind it.
 * A burst of 20 triggers results in at most 2 fetches.
 */
export function createDiffRefreshScheduler(options: {
  worktreePath: string;
  fetchDiff: (worktreePath: string) => Promise<RawWorktreeDiffPayload>;
  onBegin: (worktreePath: string) => void;
  onResolve: (worktreePath: string, payload: RawWorktreeDiffPayload) => void;
  onFail: (worktreePath: string, error: unknown) => void;
}): DiffRefreshScheduler {
  let active = true;
  let inFlight = false;
  let queued = false;

  const run = () => {
    if (!active) return;
    inFlight = true;
    queued = false;
    options.onBegin(options.worktreePath);

    let pending: Promise<RawWorktreeDiffPayload>;
    try {
      pending = Promise.resolve(options.fetchDiff(options.worktreePath));
    } catch (error) {
      pending = Promise.reject(error);
    }

    pending
      .then(
        (result) => {
          if (!active) return;
          options.onResolve(options.worktreePath, result);
        },
        (error: unknown) => {
          if (!active) return;
          options.onFail(options.worktreePath, error);
        },
      )
      .finally(() => {
        inFlight = false;
        if (active && queued) {
          queued = false;
          run();
        }
      });
  };

  return {
    trigger: () => {
      if (!active) return;
      if (inFlight) {
        queued = true;
        return;
      }
      run();
    },
    dispose: () => {
      active = false;
      queued = false;
    },
    isInFlight: () => inFlight,
    hasQueued: () => queued,
  };
}

export function useWorktreeDiff(worktreePath: string | null) {
  const snapshot = useLeftPanelRepoStore((state) =>
    worktreePath
      ? state.diffByPath[worktreePath] ?? EMPTY_DIFF_CACHE
      : EMPTY_DIFF_CACHE,
  );
  const schedulerRef = useRef<DiffRefreshScheduler | null>(null);

  useEffect(() => {
    if (!worktreePath || !window.feynest) {
      schedulerRef.current = null;
      return;
    }

    const scheduler = createDiffRefreshScheduler({
      worktreePath,
      fetchDiff: (path) => window.feynest.project.diff(path),
      onBegin: (path) => useLeftPanelRepoStore.getState().beginDiffLoad(path),
      onResolve: (path, result) =>
        useLeftPanelRepoStore
          .getState()
          .resolveDiffLoad(path, parseDiff(result.diff, result.files)),
      onFail: (path, error) =>
        useLeftPanelRepoStore.getState().failDiffLoad(path, error),
    });
    schedulerRef.current = scheduler;

    scheduler.trigger();

    void window.feynest.git.watch(worktreePath);
    const removeGitChanged = window.feynest.git.onChanged((changedPath) => {
      if (changedPath === worktreePath) scheduler.trigger();
    });

    const handleActivity = (e: Event) => {
      if ((e as CustomEvent).detail === worktreePath) scheduler.trigger();
    };
    const handleFocus = () => scheduler.trigger();

    window.addEventListener("feynest:worktree-activity", handleActivity);
    window.addEventListener("focus", handleFocus);

    return () => {
      scheduler.dispose();
      if (schedulerRef.current === scheduler) {
        schedulerRef.current = null;
      }
      void window.feynest.git.unwatch(worktreePath);
      removeGitChanged();
      window.removeEventListener("feynest:worktree-activity", handleActivity);
      window.removeEventListener("focus", handleFocus);
    };
  }, [worktreePath]);

  const refresh = useCallback(() => {
    schedulerRef.current?.trigger();
  }, []);

  return {
    fileDiffs: snapshot.fileDiffs,
    loading: snapshot.loading,
    refreshing: snapshot.refreshing,
    error: snapshot.error,
    loadedAt: snapshot.loadedAt,
    hasLoaded: snapshot.hasLoaded,
    refresh,
  };
}
