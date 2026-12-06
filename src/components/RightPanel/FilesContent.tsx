import React, { useState, useCallback, useRef, useMemo, useEffect } from "react";
import { showFileOnCanvasFromAnywhere } from "../../files/fileTileActions";
import { createPortal } from "react-dom";
import { FileTree as PierreFileTree, useFileTree } from "@pierre/trees/react";
import type {
  ContextMenuItem as PierreContextMenuItem,
  ContextMenuOpenContext as PierreContextMenuOpenContext,
  FileTreeBatchOperation,
  FileTreeDropResult,
  FileTreeRenameEvent,
  FileTreeRowDecoration,
  FileTreeRowDecorationContext,
  GitStatusEntry as PierreGitStatusEntry,
} from "@pierre/trees";
import { useWorktreeFiles } from "../../hooks/useWorktreeFiles";
import { unloadedFolders } from "../../stores/folderListing";
import { useGitStatus } from "../../hooks/useGitStatus";
import { useT } from "../../i18n/useT";
import { useCanvasStore } from "../../stores/canvasStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { ContextMenu, type MenuItem } from "../ContextMenu";
import { useEditorItems } from "../../editors/useEditorItems";
import type { GitFileStatus, GitStatusEntry } from "../../types";
import { confirmAsync } from "../ui/confirmAsync";

interface Props {
  worktreePath: string | null;
  onFileClick: (filePath: string) => void;
  /** Shown to the user: files are listed and watched only then. */
  active: boolean;
  /** How tall it would be with everything listed, for a place that fits itself to it. */
  onContentHeight?: (height: number) => void;
}

// Map our git status codes to @pierre/trees status strings.
// `@pierre/trees` does not have an explicit "conflict" status, so unmerged
// (U) is mapped to "deleted" — the most attention-grabbing visual treatment
// available — to preserve conflict visibility (instead of being lost as a
// generic "modified" change). Copied (C) maps to "renamed" since both are
// derived from existing files; "added" would mis-imply a fresh creation.
const GIT_STATUS_MAP: Record<GitFileStatus, PierreGitStatusEntry["status"]> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "renamed",
  U: "deleted",
  "?": "untracked",
};

// Lower number = higher priority (mirrors original FilesContent priority order).
// When a file appears in both staged and unstaged lists, we surface the more
// alarming status (U > D > M > A > R > C > ?).
const STATUS_PRIORITY: Record<GitFileStatus, number> = {
  U: 0,
  D: 1,
  M: 2,
  A: 3,
  R: 4,
  C: 5,
  "?": 6,
};

const NEW_ENTRY_PREFIX = "__pierre_new_";

export function buildPierreGitStatus(
  changedFiles: GitStatusEntry[],
  stagedFiles: GitStatusEntry[],
  ignoredPaths: string[],
): PierreGitStatusEntry[] {
  const statusMap = new Map<string, GitFileStatus>();
  for (const entry of [...changedFiles, ...stagedFiles]) {
    const existing = statusMap.get(entry.path);
    if (
      !existing ||
      STATUS_PRIORITY[entry.status] < STATUS_PRIORITY[existing]
    ) {
      statusMap.set(entry.path, entry.status);
    }
  }
  const result: PierreGitStatusEntry[] = [];
  for (const [path, status] of statusMap) {
    const mapped = GIT_STATUS_MAP[status];
    if (mapped) result.push({ path, status: mapped });
  }

  // `fs:list-ignored-files` includes ignored directory paths from Git's
  // --directory mode. Do not infer ancestors here: a rule like
  // src/generated/*.js ignores one file, not the whole src/ tree.
  const ignoredStatusPaths = new Set<string>();
  for (const path of ignoredPaths) {
    ignoredStatusPaths.add(path);
  }
  for (const path of ignoredStatusPaths) {
    result.push({ path, status: "ignored" });
  }
  return result;
}

function stripDirectorySlash(path: string): string {
  return path.endsWith("/") ? path.slice(0, -1) : path;
}

function getPathBasename(path: string): string {
  const stripped = stripDirectorySlash(path);
  const index = stripped.lastIndexOf("/");
  const name = index === -1 ? stripped : stripped.slice(index + 1);
  return path.endsWith("/") ? `${name}/` : name;
}

function collectAncestorDirectoryPaths(path: string): string[] {
  const stripped = stripDirectorySlash(path);
  if (!stripped) return [];
  const segments = stripped.split("/");
  const maxDepth = path.endsWith("/") ? segments.length : segments.length - 1;
  const directories: string[] = [];
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    directories.push(`${segments.slice(0, depth).join("/")}/`);
  }
  return directories;
}

function sortPathsDeepestFirst(paths: readonly string[]): string[] {
  return [...paths].sort((a, b) => {
    const depthDelta = b.split("/").length - a.split("/").length;
    return depthDelta !== 0 ? depthDelta : b.length - a.length;
  });
}

export function collectStaleAncestorDirectories(
  previousPaths: readonly string[],
  nextPaths: readonly string[],
  preservedPaths: readonly string[],
): string[] {
  const nextPathSet = new Set(nextPaths);
  const liveDirectoryPaths = new Set<string>();
  for (const path of [...nextPaths, ...preservedPaths]) {
    for (const directory of collectAncestorDirectoryPaths(path)) {
      liveDirectoryPaths.add(directory);
    }
  }

  const candidates = new Set<string>();
  for (const path of previousPaths) {
    if (nextPathSet.has(path)) continue;
    for (const directory of collectAncestorDirectoryPaths(path)) {
      candidates.add(directory);
    }
  }

  return sortPathsDeepestFirst(
    [...candidates].filter((directory) => !liveDirectoryPaths.has(directory)),
  );
}

function resolveDropDestinationPath(
  sourcePath: string,
  targetDirectoryPath: string | null,
): string {
  const basename = getPathBasename(sourcePath);
  if (targetDirectoryPath == null) return basename;
  return `${targetDirectoryPath}${basename}`;
}

export function applyFileTreeDrop(
  paths: string[],
  draggedPaths: readonly string[],
  targetDirectoryPath: string | null,
): string[] {
  const moves = draggedPaths.map((source) => ({
    from: source,
    to: resolveDropDestinationPath(source, targetDirectoryPath),
  }));
  return paths.map((path) => {
    for (const move of moves) {
      if (path === move.from) return move.to;
      if (move.from.endsWith("/") && path.startsWith(move.from)) {
        return `${move.to}${path.slice(move.from.length)}`;
      }
    }
    return path;
  });
}

export function buildFileTreeMoveRequests(
  worktreePath: string,
  draggedPaths: readonly string[],
  targetDirectoryPath: string | null,
): Array<{ from: string; to: string }> {
  return draggedPaths
    .map((sourcePath) => {
      const sourceRel = stripDirectorySlash(sourcePath);
      const destinationRel = stripDirectorySlash(
        resolveDropDestinationPath(sourcePath, targetDirectoryPath),
      );
      return {
        from: `${worktreePath}/${sourceRel}`,
        to: `${worktreePath}/${destinationRel}`,
      };
    })
    .filter((move) => move.from !== move.to);
}

export function FilesContent({ worktreePath, onFileClick, active, onContentHeight }: Props) {
  const files = useWorktreeFiles(worktreePath, active);
  // A project loaded a folder at a time has no search: it could only cover
  // the folders already open. The tree's search is fixed when the tree is
  // made, so the tree is made again when that changes.
  const searchable = files.mode !== "lazy";
  return (
    <FilesTree
      key={searchable ? "searchable" : "lazy"}
      worktreePath={worktreePath}
      onFileClick={onFileClick}
      files={files}
      searchable={searchable}
      onContentHeight={onContentHeight}
    />
  );
}

interface FilesTreeProps {
  worktreePath: string | null;
  onFileClick: (filePath: string) => void;
  files: ReturnType<typeof useWorktreeFiles>;
  searchable: boolean;
  onContentHeight?: (height: number) => void;
}

function FilesTree({ worktreePath, onFileClick, files, searchable, onContentHeight }: FilesTreeProps) {
  const t = useT();
  const editorItems = useEditorItems();
  const { paths, ignoredPaths, mode, lazyReason, folders, unreadable, watchProblem, refresh, openFolder } = files;
  const { changedFiles, stagedFiles } = useGitStatus(worktreePath);
  const fileEditorPath = useCanvasStore((s) => s.fileEditorPath);
  const { notify } = useNotificationStore.getState();

  const pierreGitStatus = useMemo<PierreGitStatusEntry[]>(
    () => buildPierreGitStatus(changedFiles, stagedFiles, ignoredPaths),
    [changedFiles, stagedFiles, ignoredPaths],
  );

  const worktreePathRef = useRef(worktreePath);
  worktreePathRef.current = worktreePath;

  const onFileClickRef = useRef(onFileClick);
  onFileClickRef.current = onFileClick;

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const pathsRef = useRef(paths);
  pathsRef.current = paths;

  const ignoredPathsRef = useRef(ignoredPaths);
  ignoredPathsRef.current = ignoredPaths;

  // Tracks the currently open file (relative to worktreePath) so the row
  // decoration renderer — which is fixed at model construction — can read the
  // latest value without being recreated.
  const openFileRelPathRef = useRef<string | null>(null);
  openFileRelPathRef.current =
    fileEditorPath && worktreePath && fileEditorPath.startsWith(worktreePath + "/")
      ? fileEditorPath.slice(worktreePath.length + 1)
      : null;

  const unreadableRef = useRef(unreadable);
  unreadableRef.current = unreadable;
  const tRef = useRef(t);
  tRef.current = t;

  const pendingCreates = useRef<Map<string, "file" | "folder">>(new Map());

  const handleRename = useCallback(
    async (event: FileTreeRenameEvent) => {
      const wtp = worktreePathRef.current;
      if (!wtp) return;

      const pendingType = pendingCreates.current.get(event.sourcePath);
      if (pendingType !== undefined) {
        pendingCreates.current.delete(event.sourcePath);
        const parts = event.destinationPath.split("/");
        const name = parts[parts.length - 1];
        const parentRelPath = parts.slice(0, -1).join("/");
        const parentAbsPath = parentRelPath ? `${wtp}/${parentRelPath}` : wtp;
        try {
          if (pendingType === "folder") {
            await window.feynest.fs.mkdir(parentAbsPath, name);
          } else {
            await window.feynest.fs.createFile(parentAbsPath, name);
          }
        } catch (err) {
          notify("error", `Create failed: ${err}`);
        }
        await refreshRef.current();
        return;
      }

      const dstName = event.destinationPath.split("/").pop()!;
      const srcName = event.sourcePath.split("/").pop()!;
      if (srcName !== dstName) {
        try {
          await window.feynest.fs.rename(`${wtp}/${event.sourcePath}`, dstName);
        } catch (err) {
          notify("error", `Rename failed: ${err}`);
        }
        await refreshRef.current();
      }
    },
    [notify],
  );

  type FileTreeModel = ReturnType<typeof useFileTree>["model"];
  const modelRef = useRef<FileTreeModel | null>(null);
  // Tracks the last (model, worktree, paths) tuple we successfully synced
  // into the tree. Used to compute add/remove diffs on subsequent renders so
  // a watcher tick or store revalidation does not nuke the user's expansion
  // state via a wholesale resetPaths. Reset on model re-creation (strict-mode
  // remount) and on worktree boundary.
  const trackedSyncRef = useRef<{
    model: FileTreeModel;
    wt: string;
    paths: string[];
  } | null>(null);
  // Same idea for ignored, but additions are streamed via requestIdleCallback
  // so the "applied" snapshot only advances once the chunk runner finishes.
  const ignoredSyncRef = useRef<{
    model: FileTreeModel;
    wt: string;
    paths: string[];
  } | null>(null);

  const handleTreeDropComplete = useCallback(
    (event: FileTreeDropResult) => {
      const wtp = worktreePathRef.current;
      const model = modelRef.current;
      if (!wtp || !model) return;

      const targetDirectoryPath =
        event.target.kind === "root" ? null : event.target.directoryPath;
      const previousTracked = pathsRef.current;
      const previousIgnored = ignoredPathsRef.current;
      const nextTracked = applyFileTreeDrop(
        previousTracked,
        event.draggedPaths,
        targetDirectoryPath,
      );
      const nextIgnored = applyFileTreeDrop(
        previousIgnored,
        event.draggedPaths,
        targetDirectoryPath,
      );
      const wtKey = wtp;

      trackedSyncRef.current = { model, wt: wtKey, paths: nextTracked };
      ignoredSyncRef.current = { model, wt: wtKey, paths: nextIgnored };

      const moves = buildFileTreeMoveRequests(
        wtp,
        event.draggedPaths,
        targetDirectoryPath,
      );
      if (moves.length === 0) return;

      void (async () => {
        try {
          for (const move of moves) {
            await window.feynest.fs.move(move.from, move.to);
          }
          await refreshRef.current();
        } catch (err) {
          try {
            model.resetPaths([...previousTracked, ...previousIgnored]);
            trackedSyncRef.current = {
              model,
              wt: wtKey,
              paths: previousTracked,
            };
            ignoredSyncRef.current = {
              model,
              wt: wtKey,
              paths: previousIgnored,
            };
          } catch {
            trackedSyncRef.current = null;
            ignoredSyncRef.current = null;
          }
          notify("error", `Move failed: ${err}`);
          await refreshRef.current();
        }
      })();
    },
    [notify],
  );

  // Independent open-file marker driven by `fileEditorPath` (not by selection).
  // Returns a small bullet decoration on the row currently open in the file
  // editor; selection state is unaffected by clicks elsewhere in the tree.
  const renderRowDecoration = useCallback(
    (context: FileTreeRowDecorationContext): FileTreeRowDecoration | null => {
      const openRel = openFileRelPathRef.current;
      if (openRel != null && context.item.path === openRel) {
        return { text: "●", title: "Open in editor" };
      }
      // A folder loaded on opening that couldn't be read (macOS privacy
      // protection, permissions): say so rather than show it empty.
      const why = unreadableRef.current[context.item.path];
      if (why != null) return { text: "⚠", title: tRef.current.files_folder_unreadable(why) };
      return null;
    },
    [],
  );

  const { model } = useFileTree({
    paths: [],
    initialExpansion: "closed",
    search: searchable,
    renderRowDecoration,
    renaming: {
      onRename: handleRename,
    },
    composition: {
      // Right-click, or the ⋯ on the row under the pointer, whose first
      // item for a file is Show on canvas.
      contextMenu: {
        enabled: true,
        triggerMode: "both",
        buttonVisibility: "when-needed",
      },
    },
    dragAndDrop: {
      canDrop: () => worktreePathRef.current != null,
      onDropComplete: handleTreeDropComplete,
      onDropError: (error) => notify("error", `Move failed: ${error}`),
    },
  });

  modelRef.current = model;

  // Tracked paths are small (~1k typical) so we apply them synchronously.
  // First time we see a (model, worktree) pair we resetPaths wholesale; on
  // subsequent renders within the same pair we diff against trackedSyncRef
  // and apply only the delta, which preserves expansion / focus / scroll
  // through watcher ticks and store revalidations.
  useEffect(() => {
    const wtKey = worktreePath ?? "";
    const synced = trackedSyncRef.current;
    if (!synced || synced.model !== model || synced.wt !== wtKey) {
      try {
        model.resetPaths(paths);
      } catch (err) {
        console.warn("[FilesContent] tracked resetPaths failed:", err);
      }
      trackedSyncRef.current = { model, wt: wtKey, paths };
      return;
    }

    if (synced.paths === paths) return; // identity-equal, nothing to do

    const oldSet = new Set(synced.paths);
    const newSet = new Set(paths);
    const removedSet = new Set(synced.paths.filter((p) => !newSet.has(p)));
    const staleAncestorDirs = collectStaleAncestorDirectories(
      synced.paths,
      paths,
      ignoredPathsRef.current,
    );
    const ops: FileTreeBatchOperation[] = [];
    for (const p of sortPathsDeepestFirst(synced.paths)) {
      if (!newSet.has(p)) {
        ops.push({ path: p, type: "remove", recursive: p.endsWith("/") });
      }
    }
    for (const p of paths) {
      if (!oldSet.has(p)) ops.push({ path: p, type: "add" });
    }
    for (const p of staleAncestorDirs) {
      if (removedSet.has(p)) continue;
      ops.push({ path: p, type: "remove", recursive: true });
    }
    if (ops.length === 0) {
      trackedSyncRef.current = { model, wt: wtKey, paths };
      return;
    }
    try {
      model.batch(ops);
      trackedSyncRef.current = { model, wt: wtKey, paths };
    } catch (err) {
      // Resync via wholesale reset on inconsistency. The diff snapshot was
      // out of step with the actual model state — start over.
      console.warn(
        "[FilesContent] tracked diff batch failed, resyncing:",
        err,
      );
      try {
        model.resetPaths(paths);
        trackedSyncRef.current = { model, wt: wtKey, paths };
      } catch {
        trackedSyncRef.current = null;
      }
    }
  }, [model, worktreePath, paths]);

  // Ignored paths can be 50k+ on projects with node_modules. We diff against
  // the previously-applied snapshot (ignoredSyncRef): removes are typically
  // small and applied synchronously, additions are streamed via
  // requestIdleCallback so the main thread stays responsive while dim
  // entries fade in.
  //
  // The snapshot is updated incrementally — once after removes, then after
  // every chunk of adds — so that an interruption mid-stream (worktree
  // switch, watcher tick, strict-mode remount) leaves the snapshot in sync
  // with what is actually in the model. Each batch is also pre-filtered
  // through `model.getItem` to skip paths already present (or already gone),
  // since a partially-applied batch from a prior throw would otherwise wedge
  // the stream forever on a duplicate.
  useEffect(() => {
    const wtKey = worktreePath ?? "";
    const synced = ignoredSyncRef.current;

    let toAdd: string[];
    let toRemove: string[];
    let applied: string[];
    if (!synced || synced.model !== model || synced.wt !== wtKey) {
      toAdd = ignoredPaths;
      toRemove = [];
      applied = [];
    } else if (synced.paths === ignoredPaths) {
      return; // identity-equal
    } else {
      const oldSet = new Set(synced.paths);
      const newSet = new Set(ignoredPaths);
      toAdd = ignoredPaths.filter((p) => !oldSet.has(p));
      toRemove = synced.paths.filter((p) => !newSet.has(p));
      applied = [...synced.paths];
    }

    if (toRemove.length) {
      const ops: FileTreeBatchOperation[] = [];
      const removedSet = new Set(toRemove);
      const staleAncestorDirs = collectStaleAncestorDirectories(
        synced?.paths ?? [],
        ignoredPaths,
        pathsRef.current,
      );
      for (const p of sortPathsDeepestFirst(toRemove)) {
        if (model.getItem(p) != null) {
          ops.push({ path: p, type: "remove", recursive: p.endsWith("/") });
        }
      }
      for (const p of staleAncestorDirs) {
        if (removedSet.has(p)) continue;
        if (model.getItem(p) != null) {
          ops.push({ path: p, type: "remove", recursive: true });
        }
      }
      if (ops.length) {
        try {
          model.batch(ops);
        } catch (err) {
          console.warn("[FilesContent] ignored remove batch failed:", err);
        }
      }
      const removeSet = new Set(toRemove);
      applied = applied.filter((p) => !removeSet.has(p));
      ignoredSyncRef.current = { model, wt: wtKey, paths: applied };
    }

    if (toAdd.length === 0) {
      // applied === ignoredPaths after removes, so lock in the canonical
      // reference for cheap future identity checks.
      ignoredSyncRef.current = { model, wt: wtKey, paths: ignoredPaths };
      return;
    }

    let cancelled = false;
    const CHUNK_SIZE = 500;
    let cursor = 0;

    const processChunk = (deadline?: IdleDeadline) => {
      if (cancelled) return;
      const start = performance.now();
      while (cursor < toAdd.length) {
        const end = Math.min(cursor + CHUNK_SIZE, toAdd.length);
        const ops: FileTreeBatchOperation[] = [];
        for (let i = cursor; i < end; i++) {
          const p = toAdd[i];
          if (model.getItem(p) == null) ops.push({ path: p, type: "add" });
        }
        if (ops.length) {
          try {
            model.batch(ops);
          } catch (err) {
            // Drop this chunk's adds and continue. We still advance applied
            // below — the user will see slightly fewer dim entries until the
            // next watcher tick rediscovers the discrepancy.
            console.warn("[FilesContent] ignored add batch failed:", err);
          }
        }
        for (let i = cursor; i < end; i++) applied.push(toAdd[i]);
        ignoredSyncRef.current = { model, wt: wtKey, paths: applied };
        cursor = end;

        if (deadline) {
          if (deadline.timeRemaining() < 1) break;
        } else if (performance.now() - start > 10) {
          break;
        }
      }

      if (cancelled) return;
      if (cursor < toAdd.length) {
        schedule();
        return;
      }
      // Stream complete: swap in the canonical ignoredPaths reference so the
      // next render's `synced.paths === ignoredPaths` short-circuit fires.
      ignoredSyncRef.current = { model, wt: wtKey, paths: ignoredPaths };
    };

    const schedule = () => {
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(processChunk, { timeout: 200 });
      } else {
        setTimeout(processChunk, 0);
      }
    };

    schedule();
    return () => {
      cancelled = true;
    };
  }, [model, worktreePath, ignoredPaths]);

  useEffect(() => {
    model.setGitStatus(pierreGitStatus);
  }, [model, pierreGitStatus]);

  // Loaded a folder at a time: when a folder that isn't loaded yet is
  // opened in the tree, load it. The tree has no expand event, so this
  // checks the unloaded folders on its change notifications, once a frame.
  // Only a person opens folders here: this tree has no search, which would
  // open every matching folder, and every folder under a match matches too.
  const pendingFolders = useMemo(
    () => (mode === "lazy" ? unloadedFolders(paths, folders, unreadable) : []),
    [mode, paths, folders, unreadable],
  );
  const pendingFoldersRef = useRef(pendingFolders);
  pendingFoldersRef.current = pendingFolders;
  useEffect(() => {
    if (mode !== "lazy") return;
    let frame = 0;
    const check = () => {
      frame = 0;
      for (const folder of pendingFoldersRef.current) {
        const item = model.getItem(folder);
        if (item?.isDirectory() && (item as { isExpanded(): boolean }).isExpanded()) {
          void openFolder(folder);
        }
      }
    };
    const unsubscribe = model.subscribe(() => {
      if (!frame) frame = requestAnimationFrame(check);
    });
    check();
    return () => {
      unsubscribe();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [model, mode, openFolder]);

  // The unreadable marker is drawn at model construction; redraw on change.
  useEffect(() => {
    model.setIcons(undefined);
  }, [model, unreadable]);

  // Force the tree to re-render visible rows when the open-file path changes
  // so renderRowDecoration is re-invoked. setIcons is the cheapest no-op
  // mutation: we never set icons, so passing undefined preserves state while
  // the implementation always calls renderFileTreeRoot afterwards.
  useEffect(() => {
    model.setIcons(undefined);
  }, [model, fileEditorPath, worktreePath]);

  const buildMenuItems = useCallback(
    (
      item: PierreContextMenuItem,
      context: PierreContextMenuOpenContext,
    ): MenuItem[] => {
      const wtp = worktreePathRef.current;
      if (!wtp) return [];

      const isRoot = !item.path || item.path === "." || item.path === "";
      const isDir = item.kind === "directory";
      // The library uses canonical paths with a trailing slash for
      // directories ("src/"), but file paths without ("src/foo.ts"). Strip
      // the slash so we can build absolute paths and child relpaths without
      // doubling up.
      const stripSlash = (p: string) => (p.endsWith("/") ? p.slice(0, -1) : p);
      const itemRelPath = stripSlash(item.path);
      const targetDir = isDir
        ? itemRelPath
        : itemRelPath.split("/").slice(0, -1).join("/");
      const name = item.name;

      const startCreate = (type: "file" | "folder") => {
        context.close({ restoreFocus: false });
        const tempName = `${NEW_ENTRY_PREFIX}${Date.now()}`;
        const tempRelPath = targetDir ? `${targetDir}/${tempName}` : tempName;
        pendingCreates.current.set(tempRelPath, type);
        model.add(tempRelPath);
        if (isDir) {
          const dirHandle = model.getItem(item.path);
          if (dirHandle?.isDirectory()) {
            (dirHandle as { expand(): void }).expand();
          }
        }
        model.startRenaming(tempRelPath, { removeIfCanceled: true });
      };

      const items: MenuItem[] = [
        // A file: shown on the canvas as a tile, beside the work.
        ...(!isDir && !isRoot
          ? ([
              {
                label: t.file_tile_show_on_canvas,
                onClick: () => {
                  context.close();
                  showFileOnCanvasFromAnywhere(`${wtp}/${itemRelPath}`);
                },
              },
              { type: "separator" },
            ] as MenuItem[])
          : []),
        { label: t.ctx_new_file, onClick: () => startCreate("file") },
        { label: t.ctx_new_folder, onClick: () => startCreate("folder") },
      ];

      if (!isRoot) {
        items.push(
          { type: "separator" },
          {
            label: t.ctx_rename,
            onClick: () => {
              context.close({ restoreFocus: false });
              model.startRenaming(item.path);
            },
          },
          {
            label: t.ctx_delete,
            danger: true,
            onClick: () => {
              context.close();
              void confirmAsync({
                title: t.ctx_confirm_delete(name),
                body: t.ctx_confirm_delete_body,
                confirmLabel: t.ctx_delete,
                confirmTone: "danger",
                focusCancel: true,
              }).then((ok) => {
                if (!ok) return;
                window.feynest.fs
                  .delete(`${wtp}/${itemRelPath}`)
                  .then(() => refreshRef.current())
                  .catch((err) => notify("error", `Delete failed: ${err}`));
              });
            },
          },
        );
      }

      items.push(
        { type: "separator" },
        {
          label: t.ctx_copy_path,
          onClick: () => {
            context.close();
            navigator.clipboard.writeText(itemRelPath ? `${wtp}/${itemRelPath}` : wtp);
          },
        },
        {
          label: t.ctx_reveal(window.feynest?.app.platform ?? "darwin"),
          onClick: () => {
            context.close();
            window.feynest.fs.reveal(
              itemRelPath ? `${wtp}/${itemRelPath}` : wtp,
            );
          },
        },
        ...editorItems({ path: itemRelPath ? `${wtp}/${itemRelPath}` : wtp }).map((item) => ({
          ...item,
          onClick: () => {
            context.close();
            item.onClick();
          },
        })),
      );

      return items;
    },
    [t, model, notify, editorItems],
  );

  const renderContextMenu = useCallback(
    (item: PierreContextMenuItem, context: PierreContextMenuOpenContext) => {
      const menuItems = buildMenuItems(item, context);
      const rect = context.anchorRect;
      // The wrapping div carries `data-file-tree-context-menu-root` so the
      // library's document-level mousedown-outside check (isEventInContextMenu)
      // recognizes clicks on the portaled menu. Without it, the library closes
      // the menu on mousedown before the button's click event can fire — the
      // user sees the menu disappear without the action running.
      return createPortal(
        <div data-file-tree-context-menu-root="true">
          <ContextMenu
            x={rect.x}
            y={rect.y + rect.height}
            items={menuItems}
            onClose={() => context.close()}
          />
        </div>,
        document.body,
      );
    },
    [buildMenuItems],
  );

  const [isDragOver, setIsDragOver] = useState(false);

  const isOsDrag = useCallback((e: React.DragEvent) => {
    const types = Array.from(e.dataTransfer.types);
    return (
      types.includes("Files") &&
      !types.includes("application/x-feynest-file")
    );
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      if (!worktreePath || !isOsDrag(e)) return;
      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0) return;
      const sources = files
        .map((f) => window.feynest.fs.getFilePath(f))
        .filter(Boolean);
      if (sources.length === 0) return;
      try {
        const result = await window.feynest.fs.copy(sources, worktreePath);
        await refresh();
        if (result.skipped.length > 0) {
          notify("warn", `Skipped (already exist): ${result.skipped.join(", ")}`);
        }
      } catch (err) {
        notify("error", `Copy failed: ${err}`);
      }
    },
    [worktreePath, isOsDrag, refresh, notify],
  );

  // Walks composedPath looking for the row identifier emitted by the
  // @pierre/trees library. Events bubble out of the open shadow DOM and get
  // retargeted to the host, so we have to consult the composed path rather
  // than `event.target`. Returns the row's relative path and whether it is a
  // file or folder (or null if the event did not originate from a row).
  const findRowFromEvent = (
    e: Event,
  ): { path: string; type: "file" | "folder" } | null => {
    for (const node of e.composedPath()) {
      if (!(node instanceof HTMLElement)) continue;
      const itemPath = node.getAttribute("data-item-path");
      if (itemPath == null) continue;
      const itemType = node.getAttribute("data-item-type");
      const stripped = itemPath.endsWith("/")
        ? itemPath.slice(0, -1)
        : itemPath;
      return {
        path: stripped,
        type: itemType === "folder" ? "folder" : "file",
      };
    }
    return null;
  };

  // State-based ref so effects re-run when the container element actually
  // mounts. A plain useRef would only fire once on the first commit (which
  // happens during the loading-skeleton render where the container does not
  // exist yet) and never re-attach when the file tree finally renders.
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);

  // Capture native dragstart events that bubble out of the @pierre/trees
  // shadow DOM. The library sets `text/plain` to the row's relative path; in
  // bubble phase we override with absolute paths and add our own
  // `application/x-feynest-file` payload so terminal cards can accept the
  // drop. When the dragged row is part of the model's selection, we serialize
  // the entire selection (newline-separated) — matching the library's own
  // multi-select drag semantics.
  useEffect(() => {
    if (!containerEl) return;
    const handler = (e: DragEvent) => {
      const wtp = worktreePathRef.current;
      const m = modelRef.current;
      if (!wtp || !e.dataTransfer || !m) return;

      const origin = findRowFromEvent(e);
      if (origin == null) return;

      // The library populates dataTransfer with the canonical row path, which
      // includes a trailing slash for folders. Our model selection paths use
      // the same convention. Strip the slash so the receiving terminal sees a
      // clean absolute path.
      const stripSlash = (p: string) => (p.endsWith("/") ? p.slice(0, -1) : p);
      const selected = m.getSelectedPaths().map(stripSlash);
      const draggedRelPaths = selected.includes(origin.path)
        ? selected
        : [origin.path];
      const absPaths = draggedRelPaths.map((p) => `${wtp}/${p}`);
      const serialized = absPaths.join("\n");

      try {
        e.dataTransfer.setData("text/plain", serialized);
        e.dataTransfer.setData("application/x-feynest-file", serialized);
        e.dataTransfer.effectAllowed = "copyMove";
      } catch {}
    };
    containerEl.addEventListener("dragstart", handler);
    return () => containerEl.removeEventListener("dragstart", handler);
  }, [containerEl]);

  // Open files on click. We listen for native click events on the container
  // (rather than wiring `onSelectionChange`) so that selection updates from
  // drag-start, keyboard navigation, or programmatic API calls do not
  // accidentally open files in the editor.
  useEffect(() => {
    if (!containerEl) return;
    const handler = (e: MouseEvent) => {
      const wtp = worktreePathRef.current;
      if (!wtp) return;
      const origin = findRowFromEvent(e);
      if (origin == null || origin.type !== "file") return;
      onFileClickRef.current(`${wtp}/${origin.path}`);
    };
    containerEl.addEventListener("click", handler);
    return () => containerEl.removeEventListener("click", handler);
  }, [containerEl]);

  // Right-click on the empty area of the file tree should still offer the
  // "New File / New Folder / Reveal" menu rooted at the worktree, matching
  // the pre-@pierre/trees behavior. Row right-clicks are handled inside the
  // library and call `event.preventDefault()`, so we only act when the event
  // is still default-allowed by the time it reaches us. We also leave native
  // text inputs alone so the search box keeps its OS clipboard menu.
  const [rootCtxMenu, setRootCtxMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  useEffect(() => {
    if (!containerEl) return;
    const handler = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      for (const node of e.composedPath()) {
        if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
          return;
        }
      }
      e.preventDefault();
      setRootCtxMenu({ x: e.clientX, y: e.clientY });
    };
    containerEl.addEventListener("contextmenu", handler);
    return () => containerEl.removeEventListener("contextmenu", handler);
  }, [containerEl]);

  const buildRootMenuItems = useCallback((): MenuItem[] => {
    const wtp = worktreePathRef.current;
    if (!wtp) return [];
    const startCreate = (type: "file" | "folder") => {
      setRootCtxMenu(null);
      const tempName = `${NEW_ENTRY_PREFIX}${Date.now()}`;
      pendingCreates.current.set(tempName, type);
      model.add(tempName);
      model.startRenaming(tempName, { removeIfCanceled: true });
    };
    return [
      { label: t.ctx_new_file, onClick: () => startCreate("file") },
      { label: t.ctx_new_folder, onClick: () => startCreate("folder") },
      { type: "separator" },
      {
        label: t.ctx_copy_path,
        onClick: () => {
          setRootCtxMenu(null);
          navigator.clipboard.writeText(wtp);
        },
      },
      {
        label: t.ctx_reveal(window.feynest?.app.platform ?? "darwin"),
        onClick: () => {
          setRootCtxMenu(null);
          window.feynest.fs.reveal(wtp);
        },
      },
      ...editorItems({ path: wtp }).map((item) => ({
        ...item,
        onClick: () => {
          setRootCtxMenu(null);
          item.onClick();
        },
      })),
    ];
  }, [model, t, editorItems]);

  if (!worktreePath) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <span className="tc-label">{t.no_worktree_selected}</span>
      </div>
    );
  }

  // As tall as what's listed, for a place that fits itself to it. The tree only
  // draws the rows in view, and says how tall they'd all be on its list.
  useEffect(() => {
    if (!containerEl || !onContentHeight) return;
    let observer: MutationObserver | null = null;
    let frame = 0;
    const attach = () => {
      const root = model.getFileTreeContainer()?.shadowRoot;
      const scroll = root?.querySelector<HTMLElement>("[data-file-tree-virtualized-scroll='true']");
      const list = root?.querySelector<HTMLElement>("[data-file-tree-virtualized-list='true']");
      if (!scroll || !list) {
        frame = requestAnimationFrame(attach);
        return;
      }
      const report = () => {
        const rows = Number.parseFloat(list.style.height);
        // A search narrows the list, not the panel: it would jump as you type.
        if (!Number.isFinite(rows) || model.getSearchValue()) return;
        const style = getComputedStyle(scroll);
        const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom) || 0;
        onContentHeight(Math.ceil(containerEl.clientHeight - scroll.clientHeight + rows + padding));
      };
      observer = new MutationObserver(report);
      observer.observe(list, { attributes: true, attributeFilter: ["style"] });
      report();
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [containerEl, model, onContentHeight]);

  return (
    <div
      ref={setContainerEl}
      className={`flex-1 min-h-0 flex flex-col ${isDragOver ? "ring-1 ring-[var(--accent)]" : ""}`}
      onDragOver={(e) => {
        if (!isOsDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={handleDrop}
    >
      {mode === "lazy" && lazyReason && (
        <div
          className="shrink-0 px-3 py-1.5 text-[11px] leading-snug"
          style={{ color: "var(--text-muted)" }}
        >
          {lazyReason === "not-git" ? t.files_lazy_not_git : t.files_lazy_large}
        </div>
      )}
      {watchProblem && (
        <div
          className="shrink-0 flex items-start gap-2 px-3 py-1.5 text-[11px] leading-snug"
          style={{ color: "var(--amber)" }}
        >
          <span className="flex-1 min-w-0">
            {t.files_watch_stopped(watchProblem.reason === "limit" ? t.files_watch_limit : watchProblem.message)}
          </span>
          <button
            onClick={() => void refresh()}
            className="shrink-0 font-medium hover:underline"
            style={{ color: "var(--text-primary)" }}
          >
            {t.files_refresh}
          </button>
        </div>
      )}
      <PierreFileTree
        model={model}
        renderContextMenu={renderContextMenu}
        style={{
          flex: 1,
          minHeight: 0,
          // Map Feynest CSS variables into @pierre/trees shadow DOM via
          // inherited custom properties.
          ["--trees-theme-sidebar-bg" as string]: "var(--surface)",
          ["--trees-theme-sidebar-fg" as string]: "var(--text-primary)",
          ["--trees-theme-sidebar-header-fg" as string]: "var(--text-secondary)",
          ["--trees-theme-sidebar-border" as string]: "var(--border)",
          ["--trees-theme-list-hover-bg" as string]: "var(--surface-hover)",
          ["--trees-theme-list-active-selection-bg" as string]: "var(--accent-soft)",
          ["--trees-theme-list-active-selection-fg" as string]: "var(--text-primary)",
          ["--trees-theme-focus-ring" as string]: "var(--accent)",
          ["--trees-theme-input-bg" as string]: "var(--sidebar)",
          ["--trees-theme-input-border" as string]: "var(--border)",
          ["--trees-theme-input-fg" as string]: "var(--text-primary)",
          ["--trees-theme-scrollbar-thumb" as string]: "var(--border-hover)",
          ["--trees-theme-git-added-fg" as string]: "var(--cyan)",
          ["--trees-theme-git-modified-fg" as string]: "var(--amber)",
          ["--trees-theme-git-deleted-fg" as string]: "var(--red)",
          ["--trees-theme-git-renamed-fg" as string]: "var(--amber)",
          ["--trees-theme-git-untracked-fg" as string]: "var(--text-secondary)",
          ["--trees-theme-git-ignored-fg" as string]: "var(--text-muted)",
        } as React.CSSProperties}
      />
      {rootCtxMenu &&
        createPortal(
          <ContextMenu
            x={rootCtxMenu.x}
            y={rootCtxMenu.y}
            items={buildRootMenuItems()}
            onClose={() => setRootCtxMenu(null)}
          />,
          document.body,
        )}
    </div>
  );
}
