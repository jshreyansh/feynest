import { create } from "zustand";

import type { GitBranchInfo, GitLogEntry, GitStatusEntry } from "../types";
import type { FileDiff } from "../utils/diffParser";

export interface DiffCacheEntry {
  error: string | null;
  fileDiffs: FileDiff[];
  hasLoaded: boolean;
  loaded: boolean;
  loadedAt: number | null;
  loading: boolean;
  refreshing: boolean;
}

export interface GitLogCacheEntry {
  branches: GitBranchInfo[];
  count: number;
  error: string | null;
  hasLoaded: boolean;
  isGitRepo: boolean;
  loaded: boolean;
  loadedAt: number | null;
  loading: boolean;
  loadingMore: boolean;
  logEntries: GitLogEntry[];
  refreshing: boolean;
}

export interface GitStatusCacheEntry {
  changedFiles: GitStatusEntry[];
  error: string | null;
  hasLoaded: boolean;
  loaded: boolean;
  loadedAt: number | null;
  loading: boolean;
  refreshing: boolean;
  stagedFiles: GitStatusEntry[];
}

export const MAX_CACHED_REPO_PATHS = 4;

function normalizeLoadError(error: unknown, fallback: string): string {
  if (typeof error === "string") {
    const trimmed = error.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (error != null) {
    const text = String(error).trim();
    if (text.length > 0 && text !== "[object Object]") return text;
  }
  return fallback;
}

interface LeftPanelRepoStoreState {
  diffByPath: Record<string, DiffCacheEntry>;
  gitLogByPath: Record<string, GitLogCacheEntry>;
  gitStatusByPath: Record<string, GitStatusCacheEntry>;
  beginDiffLoad: (path: string) => void;
  beginGitLogLoad: (
    path: string,
    mode: "initial" | "refresh" | "load-more",
    count: number,
  ) => void;
  beginGitStatusLoad: (path: string) => void;
  failDiffLoad: (path: string, error?: unknown) => void;
  failGitLogLoad: (path: string, error?: unknown) => void;
  failGitStatusLoad: (path: string, error?: unknown) => void;
  resolveDiffLoad: (path: string, fileDiffs: FileDiff[], loadedAt?: number) => void;
  resolveGitLogLoad: (
    path: string,
    payload: {
      branches: GitBranchInfo[];
      count: number;
      isGitRepo: boolean;
      logEntries: GitLogEntry[];
    },
    loadedAt?: number,
  ) => void;
  resolveGitStatusLoad: (
    path: string,
    payload: {
      changedFiles: GitStatusEntry[];
      stagedFiles: GitStatusEntry[];
    },
    loadedAt?: number,
  ) => void;
  evictPath: (path: string) => void;
  prunePaths: (activePaths: ReadonlySet<string> | readonly string[]) => void;
}

export const EMPTY_DIFF_CACHE: DiffCacheEntry = Object.freeze({
  error: null,
  fileDiffs: [],
  hasLoaded: false,
  loaded: false,
  loadedAt: null,
  loading: false,
  refreshing: false,
});

export const EMPTY_GIT_LOG_CACHE: GitLogCacheEntry = Object.freeze({
  branches: [],
  count: 200,
  error: null,
  hasLoaded: false,
  isGitRepo: false,
  loaded: false,
  loadedAt: null,
  loading: false,
  loadingMore: false,
  logEntries: [],
  refreshing: false,
});

export const EMPTY_GIT_STATUS_CACHE: GitStatusCacheEntry = Object.freeze({
  changedFiles: [],
  error: null,
  hasLoaded: false,
  loaded: false,
  loadedAt: null,
  loading: false,
  refreshing: false,
  stagedFiles: [],
});

function updateRecordEntry<T>(
  record: Record<string, T>,
  key: string,
  updater: (current: T | undefined) => T,
  maxEntries: number = MAX_CACHED_REPO_PATHS,
): Record<string, T> {
  const nextValue = updater(record[key]);
  const next: Record<string, T> = {};
  for (const existingKey of Object.keys(record)) {
    if (existingKey !== key) {
      next[existingKey] = record[existingKey];
    }
  }
  next[key] = nextValue;
  const keys = Object.keys(next);
  if (keys.length > maxEntries) {
    const overflow = keys.length - maxEntries;
    for (let i = 0; i < overflow; i++) {
      delete next[keys[i]];
    }
  }
  return next;
}

function pruneRecordByActivePaths<T>(
  record: Record<string, T>,
  keep: ReadonlySet<string>,
): { next: Record<string, T>; changed: boolean } {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (keep.has(key)) {
      next[key] = value;
    } else {
      changed = true;
    }
  }
  return { next: changed ? next : record, changed };
}

export const useLeftPanelRepoStore = create<LeftPanelRepoStoreState>(
  (set) => ({
    diffByPath: {},
    gitLogByPath: {},
    gitStatusByPath: {},

    beginDiffLoad: (path) =>
      set((state) => ({
        diffByPath: updateRecordEntry(state.diffByPath, path, (current) => {
          const entry = current ?? EMPTY_DIFF_CACHE;
          return {
            ...entry,
            loading: !entry.hasLoaded,
            refreshing: entry.hasLoaded,
          };
        }),
      })),

    resolveDiffLoad: (path, fileDiffs, loadedAt = Date.now()) =>
      set((state) => ({
        diffByPath: updateRecordEntry(state.diffByPath, path, (current) => ({
          ...(current ?? EMPTY_DIFF_CACHE),
          error: null,
          fileDiffs,
          hasLoaded: true,
          loaded: true,
          loadedAt,
          loading: false,
          refreshing: false,
        })),
      })),

    failDiffLoad: (path, error) =>
      set((state) => ({
        diffByPath: updateRecordEntry(state.diffByPath, path, (current) => {
          const entry = current ?? EMPTY_DIFF_CACHE;
          return {
            ...entry,
            error: normalizeLoadError(error, "Couldn't load changes."),
            loading: false,
            refreshing: false,
          };
        }),
      })),

    beginGitLogLoad: (path, mode, count) =>
      set((state) => ({
        gitLogByPath: updateRecordEntry(state.gitLogByPath, path, (current) => {
          const entry = current ?? { ...EMPTY_GIT_LOG_CACHE, count };
          if (mode === "load-more") {
            return {
              ...entry,
              count,
              loadingMore: true,
            };
          }

          return {
            ...entry,
            count,
            loading: !entry.hasLoaded,
            refreshing: entry.hasLoaded,
            loadingMore: false,
          };
        }),
      })),

    resolveGitLogLoad: (path, payload, loadedAt = Date.now()) =>
      set((state) => ({
        gitLogByPath: updateRecordEntry(state.gitLogByPath, path, (current) => ({
          ...(current ?? EMPTY_GIT_LOG_CACHE),
          ...payload,
          error: null,
          hasLoaded: true,
          loaded: true,
          loadedAt,
          loading: false,
          loadingMore: false,
          refreshing: false,
        })),
      })),

    failGitLogLoad: (path, error) =>
      set((state) => ({
        gitLogByPath: updateRecordEntry(state.gitLogByPath, path, (current) => {
          const entry = current ?? EMPTY_GIT_LOG_CACHE;
          return {
            ...entry,
            error: normalizeLoadError(error, "Couldn't load git history."),
            loading: false,
            loadingMore: false,
            refreshing: false,
          };
        }),
      })),

    beginGitStatusLoad: (path) =>
      set((state) => ({
        gitStatusByPath: updateRecordEntry(
          state.gitStatusByPath,
          path,
          (current) => {
            const entry = current ?? EMPTY_GIT_STATUS_CACHE;
            return {
              ...entry,
              loading: !entry.hasLoaded,
              refreshing: entry.hasLoaded,
            };
          },
        ),
      })),

    resolveGitStatusLoad: (path, payload, loadedAt = Date.now()) =>
      set((state) => ({
        gitStatusByPath: updateRecordEntry(
          state.gitStatusByPath,
          path,
          (current) => ({
            ...(current ?? EMPTY_GIT_STATUS_CACHE),
            ...payload,
            error: null,
            hasLoaded: true,
            loaded: true,
            loadedAt,
            loading: false,
            refreshing: false,
          }),
        ),
      })),

    failGitStatusLoad: (path, error) =>
      set((state) => ({
        gitStatusByPath: updateRecordEntry(
          state.gitStatusByPath,
          path,
          (current) => {
            const entry = current ?? EMPTY_GIT_STATUS_CACHE;
            return {
              ...entry,
              error: normalizeLoadError(error, "Couldn't load git status."),
              loading: false,
              refreshing: false,
            };
          },
        ),
      })),

    evictPath: (path) =>
      set((state) => {
        const hasDiff = path in state.diffByPath;
        const hasLog = path in state.gitLogByPath;
        const hasStatus = path in state.gitStatusByPath;
        if (!hasDiff && !hasLog && !hasStatus) return state;
        const diffByPath = hasDiff ? { ...state.diffByPath } : state.diffByPath;
        const gitLogByPath = hasLog ? { ...state.gitLogByPath } : state.gitLogByPath;
        const gitStatusByPath = hasStatus ? { ...state.gitStatusByPath } : state.gitStatusByPath;
        if (hasDiff) delete diffByPath[path];
        if (hasLog) delete gitLogByPath[path];
        if (hasStatus) delete gitStatusByPath[path];
        return { diffByPath, gitLogByPath, gitStatusByPath };
      }),

    prunePaths: (activePaths) =>
      set((state) => {
        const keep =
          activePaths instanceof Set ? activePaths : new Set(activePaths);
        const diff = pruneRecordByActivePaths(state.diffByPath, keep);
        const log = pruneRecordByActivePaths(state.gitLogByPath, keep);
        const status = pruneRecordByActivePaths(state.gitStatusByPath, keep);
        if (!diff.changed && !log.changed && !status.changed) return state;
        return {
          diffByPath: diff.next,
          gitLogByPath: log.next,
          gitStatusByPath: status.next,
        };
      }),
  }),
);
