import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

const DIFF_SIGNAL_FILES = new Set(["HEAD", "index"]);
const LOG_SIGNAL_FILES = new Set([
  "HEAD",
  "COMMIT_EDITMSG",
  "MERGE_HEAD",
  "REBASE_HEAD",
  "FETCH_HEAD",
  "rebase-merge",
]);

interface GitWatchCallbacks {
  onChanged?: () => void;
  onLogChanged?: () => void;
  onPresenceChanged?: (isGitRepo: boolean) => void;
}

interface GitWatchState {
  callbacks: GitWatchCallbacks;
  gitDir: string | null;
  gitDirWatcher: fs.FSWatcher | null;
  presenceWatcher: fs.FSWatcher | null;
  diffTimer: NodeJS.Timeout | null;
  logTimer: NodeJS.Timeout | null;
  isGitRepo: boolean;
  resolution: AbortController | null;
}

function isRelevantGitSignal(name: string | null): boolean {
  if (!name) return true;
  if (name === "index.lock") return false;
  return DIFF_SIGNAL_FILES.has(name) || LOG_SIGNAL_FILES.has(name);
}

/**
 * Watches the worktree root for .git presence changes and the resolved git dir
 * for diff/log refresh signals. All callbacks are debounced by 500ms.
 */
export class GitFileWatcher {
  private states = new Map<string, GitWatchState>();
  private lastMtimes = new Map<string, number>();

  constructor(private readonly gitCommand = "git", private readonly timeoutMs = 5000) {}

  watch(worktreePath: string, callbacks: GitWatchCallbacks): void {
    if (this.states.has(worktreePath)) return;

    const state: GitWatchState = {
      callbacks,
      gitDir: null,
      gitDirWatcher: null,
      presenceWatcher: null,
      diffTimer: null,
      logTimer: null,
      isGitRepo: false,
      resolution: null,
    };

    this.states.set(worktreePath, state);
    this.watchGitPresence(worktreePath, (isGitRepo) => {
      callbacks.onPresenceChanged?.(isGitRepo);
    });

    void this.refreshPresenceState(worktreePath, () => {});
  }

  watchGitPresence(
    dirPath: string,
    callback: (isGitRepo: boolean) => void,
  ): void {
    const state = this.states.get(dirPath);
    if (!state || state.presenceWatcher) return;

    try {
      state.presenceWatcher = fs.watch(dirPath, (_event, changedFile) => {
        if (changedFile && changedFile !== ".git") {
          return;
        }
        this.refreshPresenceState(dirPath, callback);
      });
      state.presenceWatcher.on("error", (err) => {
        console.error(`[GitWatcher] presence watch error for ${dirPath}:`, err);
        state.presenceWatcher?.close();
        state.presenceWatcher = null;
      });
    } catch {
      state.presenceWatcher = null;
    }
  }

  unwatch(worktreePath: string): void {
    const state = this.states.get(worktreePath);
    if (!state) return;

    state.resolution?.abort();
    state.gitDirWatcher?.close();
    state.presenceWatcher?.close();
    if (state.diffTimer) clearTimeout(state.diffTimer);
    if (state.logTimer) clearTimeout(state.logTimer);
    this.states.delete(worktreePath);

    for (const key of this.lastMtimes.keys()) {
      if (key.startsWith(`${worktreePath}:`)) {
        this.lastMtimes.delete(key);
      }
    }
  }

  unwatchAll(): void {
    for (const worktreePath of [...this.states.keys()]) {
      this.unwatch(worktreePath);
    }
  }

  private async refreshPresenceState(
    worktreePath: string,
    callback: (isGitRepo: boolean) => void,
  ) {
    const state = this.states.get(worktreePath);
    if (!state) return;

    state.resolution?.abort();
    const resolution = new AbortController();
    state.resolution = resolution;
    const gitDir = await this.resolveGitDir(worktreePath, resolution.signal);
    if (this.states.get(worktreePath) !== state || state.resolution !== resolution) return;
    state.resolution = null;
    const nextIsRepo = gitDir !== null;
    if (nextIsRepo === state.isGitRepo) {
      return;
    }

    state.isGitRepo = nextIsRepo;
    callback(nextIsRepo);

    if (nextIsRepo) {
      this.startGitDirectoryWatch(worktreePath, gitDir);
      return;
    }

    state.gitDirWatcher?.close();
    state.gitDirWatcher = null;
    state.gitDir = null;
  }

  private startGitDirectoryWatch(
    worktreePath: string,
    resolvedGitDir: string,
  ) {
    const state = this.states.get(worktreePath);
    if (!state) return;

    const gitDir = resolvedGitDir;
    if (!gitDir) return;

    state.gitDirWatcher?.close();
    state.gitDir = gitDir;

    for (const name of new Set([...DIFF_SIGNAL_FILES, ...LOG_SIGNAL_FILES])) {
      this.recordMtime(worktreePath, gitDir, name);
    }

    try {
      state.gitDirWatcher = fs.watch(gitDir, (event, changedFile) => {
        const name = typeof changedFile === "string" ? changedFile : null;
        if (!isRelevantGitSignal(name)) {
          return;
        }
        if (name && !this.didFileChange(worktreePath, gitDir, name, event)) {
          return;
        }

        if (!name || DIFF_SIGNAL_FILES.has(name)) {
          this.scheduleDiffEvent(worktreePath);
        }
        if (!name || LOG_SIGNAL_FILES.has(name)) {
          this.scheduleLogEvent(worktreePath);
        }
      });
      state.gitDirWatcher.on("error", (err) => {
        console.error(
          `[GitWatcher] gitDir watch error for ${worktreePath}:`,
          err,
        );
        state.gitDirWatcher?.close();
        state.gitDirWatcher = null;
      });
    } catch {
      state.gitDirWatcher = null;
    }
  }

  private scheduleDiffEvent(worktreePath: string) {
    const state = this.states.get(worktreePath);
    if (!state) return;
    if (state.diffTimer) clearTimeout(state.diffTimer);
    state.diffTimer = setTimeout(() => {
      state.diffTimer = null;
      state.callbacks.onChanged?.();
    }, 500);
    state.diffTimer.unref?.();
  }

  private scheduleLogEvent(worktreePath: string) {
    const state = this.states.get(worktreePath);
    if (!state) return;
    if (state.logTimer) clearTimeout(state.logTimer);
    state.logTimer = setTimeout(() => {
      state.logTimer = null;
      state.callbacks.onLogChanged?.();
    }, 500);
    state.logTimer.unref?.();
  }

  private resolveGitDir(worktreePath: string, signal: AbortSignal): Promise<string | null> {
    return new Promise((resolve) => {
      execFile(this.gitCommand, ["rev-parse", "--git-dir"], {
        cwd: worktreePath, encoding: "utf8", timeout: this.timeoutMs, killSignal: "SIGKILL", signal,
      }, (error, stdout) => {
        const dir = stdout.trim();
        resolve(error || !dir ? null : path.resolve(worktreePath, dir));
      });
    });
  }

  private recordMtime(worktreePath: string, gitDir: string, name: string) {
    const key = `${worktreePath}:${name}`;
    try {
      this.lastMtimes.set(key, fs.statSync(path.join(gitDir, name)).mtimeMs);
    } catch {
      this.lastMtimes.set(key, 0);
    }
  }

  private didFileChange(
    worktreePath: string,
    gitDir: string,
    name: string,
    event: string,
  ): boolean {
    const filePath = path.join(gitDir, name);
    const key = `${worktreePath}:${name}`;
    let newMtime = 0;
    try {
      newMtime = fs.statSync(filePath).mtimeMs;
    } catch {
      if (event === "rename") {
        this.lastMtimes.set(key, 0);
        return true;
      }
      return false;
    }

    const lastMtime = this.lastMtimes.get(key) ?? 0;
    if (event !== "rename" && newMtime === lastMtime) {
      return false;
    }
    this.lastMtimes.set(key, newMtime);
    return true;
  }
}
