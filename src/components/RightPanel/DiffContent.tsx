import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import type { DiffLineMark, DiffSide } from "../../../shared/mark";
import { useEditorItems } from "../../editors/useEditorItems";
import { useWorktreeDiff } from "../../hooks/useWorktreeDiff";
import { useT } from "../../i18n/useT";
import {
  CODE_CHANGED_NOTE_NOTICE,
  relocateDiffNote,
  sendBatchedDiffNotes,
  useDiffNotesStore,
  type RelocatedDiffNote,
} from "../../stores/diffNotesStore";
import { useProjectStore } from "../../stores/projectStore";
import {
  firstChangedLine,
  isDeletedInDiff,
  type FileDiff,
} from "../../utils/diffParser";
import { ContextMenu } from "../ContextMenu";
import { toggleExpandedFiles } from "../diffCardExpansion";
import { useReadThroughStore } from "../../stores/readThroughStore";
import { Button, Dropdown, StatusChip, TextArea } from "../ui/parts";
import { ReadThrough, ReadThroughButton } from "./ReadThrough";

interface Props {
  worktreePath: string | null;
  isGitRepo: boolean;
  /** A file (relative to the folder) to open, and bring into view, first. */
  focusFile?: string;
  /** The pane's heading above holds its actions. */
  headed?: boolean;
}

export interface ParsedDiffLine {
  raw: string;
  text: string;
  side: DiffSide | null;
  oldLine: number | null;
  newLine: number | null;
  anchorLine: number | null;
}

export function formatClockHHMM(timestamp: number | null): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "--:--";
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function computeDiffFingerprint(fileDiffs: readonly FileDiff[]): string {
  let hash = 2166136261;
  for (const fd of fileDiffs) {
    const chunk = `${fd.file.name}:${fd.file.additions}:${fd.file.deletions}:${fd.hunks.join("\n")}`;
    for (let i = 0; i < chunk.length; i += 1) {
      hash ^= chunk.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return `df_${(hash >>> 0).toString(16)}`;
}

export function extractDiffLines(hunks: readonly string[]): ParsedDiffLine[] {
  const lines = hunks.join("\n").split("\n");
  const out: ParsedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const raw of lines) {
    const headerMatch = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (headerMatch) {
      oldLine = Number(headerMatch[1]);
      newLine = Number(headerMatch[2]);
      inHunk = true;
      out.push({
        raw,
        text: raw,
        side: null,
        oldLine: null,
        newLine: null,
        anchorLine: null,
      });
      continue;
    }

    if (
      !inHunk ||
      raw.startsWith("+++") ||
      raw.startsWith("---") ||
      raw.startsWith("index ") ||
      raw.startsWith("\\")
    ) {
      out.push({
        raw,
        text: raw,
        side: null,
        oldLine: null,
        newLine: null,
        anchorLine: null,
      });
      continue;
    }

    if (raw.startsWith("+")) {
      const currentNew = newLine++;
      out.push({
        raw,
        text: raw.slice(1),
        side: "new",
        oldLine: null,
        newLine: currentNew,
        anchorLine: currentNew,
      });
    } else if (raw.startsWith("-")) {
      const currentOld = oldLine++;
      out.push({
        raw,
        text: raw.slice(1),
        side: "old",
        oldLine: currentOld,
        newLine: null,
        anchorLine: currentOld,
      });
    } else {
      const currentOld = oldLine++;
      const currentNew = newLine++;
      out.push({
        raw,
        text: raw.startsWith(" ") ? raw.slice(1) : raw,
        side: "context",
        oldLine: currentOld,
        newLine: currentNew,
        anchorLine: currentNew,
      });
    }
  }

  return out;
}

function buildRelocationLines(parsed: readonly ParsedDiffLine[], side: DiffSide): string[] {
  const maxLine = parsed.reduce((max, line) => {
    const n = side === "old" ? line.oldLine : line.newLine;
    return n && n > max ? n : max;
  }, 0);
  if (maxLine === 0) return [];
  const arr = new Array<string>(maxLine).fill("");
  for (const line of parsed) {
    const n = side === "old" ? line.oldLine : line.newLine;
    if (n && n >= 1) {
      arr[n - 1] = line.text;
    }
  }
  return arr;
}

function ChangeBar({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  const total = additions + deletions;
  if (total === 0) return null;
  const max = 5;
  const addBlocks = Math.round((additions / total) * max);
  const delBlocks = max - addBlocks;
  return (
    <span className="inline-flex gap-px ml-1">
      {Array.from({ length: addBlocks }, (_, i) => (
        <span
          key={`a${i}`}
          className="w-1.5 h-1.5 rounded-full"
          style={{ backgroundColor: "var(--status-info)" }}
        />
      ))}
      {Array.from({ length: delBlocks }, (_, i) => (
        <span
          key={`d${i}`}
          className="w-1.5 h-1.5 rounded-full"
          style={{ backgroundColor: "var(--status-err)" }}
        />
      ))}
    </span>
  );
}

/** One shared list: a new `[]` from a store selector on every read re-renders forever. */
const NO_NOTES: DiffLineMark[] = [];

interface PendingLineDraft {
  filePath: string;
  side: DiffSide;
  lineNumber: number;
  snippet: string;
}

export function DiffContent({ worktreePath, isGitRepo, focusFile, headed = false }: Props) {
  const t = useT();
  // A folder without git has no diff to ask for; asking only fails, and the
  // failure used to read as "No changes".
  const { fileDiffs, loading, refreshing, error, loadedAt, hasLoaded, refresh } =
    useWorktreeDiff(isGitRepo ? worktreePath : null);
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(
    () => new Set(focusFile ? [focusFile] : []),
  );
  // The file it was opened on scrolls into view once the diff has loaded.
  const focusRef = useRef<HTMLDivElement | null>(null);
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (!focusFile || scrolledTo.current === focusFile || !focusRef.current) return;
    scrolledTo.current = focusFile;
    focusRef.current.scrollIntoView({ block: "start" });
  });
  const readingThrough = useReadThroughStore((s) => (worktreePath ? s.byFolder[worktreePath]?.open ?? false : false));
  // A file chosen in the read-through: the list comes back at its diff.
  const listRef = useRef<HTMLDivElement | null>(null);
  const [goTo, setGoTo] = useState<string | null>(null);
  useEffect(() => {
    if (!goTo || readingThrough) return;
    const row = [...(listRef.current?.children ?? [])].find((el) => (el as HTMLElement).dataset.file === goTo);
    row?.scrollIntoView({ block: "start" });
    row?.querySelector("button")?.focus({ preventScroll: true });
    setGoTo(null);
  }, [goTo, readingThrough]);
  const editorItems = useEditorItems();
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    target: { path: string; line?: number };
  } | null>(null);

  const notes = useDiffNotesStore((s) =>
    worktreePath ? s.notesByWorktree[worktreePath] ?? NO_NOTES : NO_NOTES,
  );
  const lastReceipt = useDiffNotesStore((s) =>
    worktreePath ? s.lastReceiptByWorktree[worktreePath] : undefined,
  );
  const addNote = useDiffNotesStore((s) => s.addNote);
  const removeNote = useDiffNotesStore((s) => s.removeNote);

  const projects = useProjectStore((s) => s.projects);
  const agentOptions = useMemo(() => {
    const options: Array<{ value: string; label: string; detail?: string }> = [
      { value: "__manager__", label: "Manager chat", detail: "Workdesk manager" },
    ];
    if (!worktreePath) return options;
    for (const project of projects) {
      for (const wt of project.worktrees) {
        if (wt.path !== worktreePath) continue;
        for (const term of wt.terminals) {
          if (term.stashed || term.type === "shell" || term.type === "lazygit") {
            continue;
          }
          options.push({
            value: term.id,
            label: term.customTitle || term.agentName || term.title || term.type,
            detail: term.type,
          });
        }
      }
    }
    return options;
  }, [projects, worktreePath]);

  const [selectedAgentId, setSelectedAgentId] = useState<string>("__manager__");
  const [pendingDraft, setPendingDraft] = useState<PendingLineDraft | null>(null);
  const [draftText, setDraftText] = useState("");
  const [sendingNotes, setSendingNotes] = useState(false);

  const diffFingerprint = useMemo(
    () => computeDiffFingerprint(fileDiffs),
    [fileDiffs],
  );

  const parsedByFile = useMemo(() => {
    const map = new Map<string, ParsedDiffLine[]>();
    for (const fd of fileDiffs) {
      map.set(fd.file.name, extractDiffLines(fd.hunks));
    }
    return map;
  }, [fileDiffs]);

  const relocationsByNoteId = useMemo(() => {
    const map = new Map<string, RelocatedDiffNote>();
    for (const mark of notes) {
      const parsed = parsedByFile.get(mark.filePath);
      if (!parsed) {
        map.set(mark.id, {
          mark,
          status: "changed",
          startLine: mark.startLine,
          endLine: mark.endLine,
          warning: CODE_CHANGED_NOTE_NOTICE,
        });
        continue;
      }
      const lines = buildRelocationLines(parsed, mark.side);
      map.set(mark.id, relocateDiffNote(mark, lines));
    }
    return map;
  }, [notes, parsedByFile]);

  const unsentNotes = useMemo(
    () => notes.filter((n) => !n.deliveredAt),
    [notes],
  );

  if (!worktreePath) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <span className="tc-caption">{t.no_worktree_selected}</span>
      </div>
    );
  }

  if (!isGitRepo) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center gap-1 px-4 text-center"
        data-testid="diff-not-git"
      >
        <span className="tc-caption">{t.git_not_repository}</span>
        <span className="text-[11px] text-[var(--text-muted)]">
          {t.diff_not_repository_hint}
        </span>
      </div>
    );
  }

  if (loading && !hasLoaded) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <span className="tc-label">{t.loading}</span>
      </div>
    );
  }

  // Honest first-load error: never show "No changes" when the diff load failed.
  if (!hasLoaded && error) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center gap-3 px-5 text-center"
        data-testid="diff-load-error"
      >
        <div
          className="flex h-9 w-9 items-center justify-center rounded-full"
          style={{
            backgroundColor: "var(--status-err-soft)",
            color: "var(--status-err-ink)",
          }}
        >
          <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" />
        </div>
        <div className="flex max-w-[320px] flex-col gap-1">
          <span className="text-[13px] font-medium text-[var(--text-primary)]">
            Couldn&apos;t load changes
          </span>
          <span className="text-[12px] text-[var(--text-secondary)] break-words">
            {error}
          </span>
        </div>
        <Button
          tone="neutral"
          size="sm"
          onClick={refresh}
          leading={<RefreshCw size={12} strokeWidth={1.75} />}
        >
          Try again
        </Button>
      </div>
    );
  }

  // Show "No changes" ONLY after a successful empty load.
  if (hasLoaded && !error && fileDiffs.length === 0) {
    return (
      <div
        className="flex-1 flex items-center justify-center"
        data-testid="diff-empty"
      >
        <span className="tc-caption">{t.no_changes}</span>
      </div>
    );
  }

  const totalAdd = fileDiffs.reduce((s, f) => s + f.file.additions, 0);
  const totalDel = fileDiffs.reduce((s, f) => s + f.file.deletions, 0);

  const handleSaveDraft = () => {
    if (!pendingDraft || !draftText.trim()) return;
    addNote(worktreePath, {
      filePath: pendingDraft.filePath,
      side: pendingDraft.side,
      startLine: pendingDraft.lineNumber,
      endLine: pendingDraft.lineNumber,
      snippet: pendingDraft.snippet,
      diffFingerprint,
      note: draftText.trim(),
      targetTerminalId:
        selectedAgentId === "__manager__" ? null : selectedAgentId,
    });
    setPendingDraft(null);
    setDraftText("");
  };

  const handleSendNotes = async () => {
    if (sendingNotes || unsentNotes.length === 0) return;
    setSendingNotes(true);
    try {
      const targetOpt = agentOptions.find((o) => o.value === selectedAgentId);
      await sendBatchedDiffNotes({
        worktreePath,
        noteIds: unsentNotes.map((n) => n.id),
        targetTerminalId:
          selectedAgentId === "__manager__" ? null : selectedAgentId,
        targetLabel: targetOpt?.label ?? "Manager chat",
        relocations: relocationsByNoteId,
      });
    } finally {
      setSendingNotes(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--surface-pane)]">
      {/* Quiet stale-refresh warning banner when refresh failed with prior content */}
      {hasLoaded && error && (
        <div
          className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--divider)] px-3 py-2 text-[11px]"
          style={{
            backgroundColor: "var(--status-warn-soft)",
            color: "var(--status-warn-ink)",
          }}
          data-testid="diff-stale-banner"
          title={error}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle size={12} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">
              Couldn&apos;t refresh · Showing {formatClockHHMM(loadedAt)}
            </span>
          </span>
          <Button
            tone="quiet"
            size="sm"
            onClick={refresh}
            leading={<RefreshCw size={11} strokeWidth={1.75} />}
          >
            Try again
          </Button>
        </div>
      )}

      <div className="px-3 py-2 border-b border-[var(--divider)] shrink-0 flex items-center justify-between gap-2">
        <span className="tc-eyebrow flex items-center gap-2">
          <span style={{ color: "var(--text-secondary)" }}>
            {t.file_count(fileDiffs.length)}
          </span>
          <span
            className="tc-mono tc-num"
            style={{ color: "var(--status-info-ink)", letterSpacing: 0 }}
          >
            +{totalAdd}
          </span>
          <span
            className="tc-mono tc-num"
            style={{ color: "var(--status-err-ink)", letterSpacing: 0 }}
          >
            −{totalDel}
          </span>
        </span>
        {!headed && <ReadThroughButton folder={worktreePath} />}
        {refreshing && (
          <span
            className="shrink-0 h-1.5 w-1.5 rounded-full animate-pulse"
            style={{ backgroundColor: "var(--accent)" }}
            title={t.loading}
          />
        )}
      </div>

      {/* Batched line notes send bar & delivery receipt */}
      {(unsentNotes.length > 0 || lastReceipt) && (
        <div
          className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--divider)] bg-[var(--surface-card)] px-3 py-2"
          data-testid="diff-notes-bar"
        >
          {unsentNotes.length > 0 ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <StatusChip tone="info">
                  {unsentNotes.length} line note
                  {unsentNotes.length === 1 ? "" : "s"}
                </StatusChip>
                <Dropdown
                  value={selectedAgentId}
                  options={agentOptions}
                  onChange={setSelectedAgentId}
                  label="Send diff notes to"
                  size="sm"
                />
              </div>
              <Button
                tone="primary"
                size="sm"
                busy={sendingNotes}
                onClick={() => void handleSendNotes()}
                leading={<Send size={11} strokeWidth={1.75} />}
              >
                Send {unsentNotes.length} note
                {unsentNotes.length === 1 ? "" : "s"}
              </Button>
            </>
          ) : lastReceipt ? (
            <div className="flex w-full items-center justify-between gap-2 text-[11px]">
              <span
                className="flex min-w-0 items-center gap-1.5"
                style={{
                  color: lastReceipt.delivered
                    ? "var(--status-ok-ink)"
                    : "var(--status-warn-ink)",
                }}
              >
                {lastReceipt.delivered ? (
                  <CheckCircle2 size={12} strokeWidth={1.75} className="shrink-0" />
                ) : (
                  <AlertTriangle size={12} strokeWidth={1.75} className="shrink-0" />
                )}
                <span className="truncate">
                  {lastReceipt.delivered
                    ? `Sent ${lastReceipt.count} note${lastReceipt.count === 1 ? "" : "s"} to ${lastReceipt.targetLabel} at ${formatClockHHMM(lastReceipt.deliveredAt)}`
                    : lastReceipt.error ?? "Couldn't send diff notes."}
                </span>
              </span>
            </div>
          ) : null}
        </div>
      )}

      {readingThrough && (
        <ReadThrough
          folder={worktreePath}
          version={loadedAt}
          onOpenFile={(name) => {
            setExpandedFiles((current) => new Set(current).add(name));
            setGoTo(name);
            useReadThroughStore.getState().show(worktreePath, false);
          }}
        />
      )}
      {fileDiffs.length === 0 && error ? (
        <div className="flex-1 flex items-center justify-center px-4 text-center">
          <span className="text-[12px] text-[var(--text-muted)]">
            Showing empty diff from {formatClockHHMM(loadedAt)}.
          </span>
        </div>
      ) : (
        // Kept while the read-through is up, so what was open and being written is still there after.
        <div ref={listRef} className="flex-1 overflow-auto min-h-0" hidden={readingThrough}>
          {fileDiffs.map((fd) => {
            const parsedLines = parsedByFile.get(fd.file.name) ?? [];
            const fileNotes = notes.filter((n) => n.filePath === fd.file.name);
            const changedNotes = fileNotes.filter(
              (n) => relocationsByNoteId.get(n.id)?.status === "changed",
            );

            return (
              <div
                key={fd.file.name}
                data-file={fd.file.name}
                ref={fd.file.name === focusFile ? focusRef : undefined}
              >
                <button
                  type="button"
                  className="tc-row-icon w-full flex items-center gap-2 px-3 py-2 hover:bg-[var(--surface-card-hover)] text-left"
                  onClick={() =>
                    setExpandedFiles((current) =>
                      toggleExpandedFiles(current, fd.file.name),
                    )
                  }
                  onContextMenu={(e) => {
                    const target = {
                      path: `${worktreePath}/${fd.file.name}`,
                      line: firstChangedLine(fd.hunks),
                    };
                    if (
                      isDeletedInDiff(fd.hunks) ||
                      editorItems(target).length === 0
                    ) {
                      return;
                    }
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, target });
                  }}
                >
                  <svg
                    width="8"
                    height="8"
                    viewBox="0 0 8 8"
                    fill="none"
                    className={`shrink-0 ${expandedFiles.has(fd.file.name) ? "rotate-90" : ""}`}
                    style={{
                      transition:
                        "transform var(--duration-quick) var(--ease-glide)",
                    }}
                  >
                    <path
                      d="M2 1L6 4L2 7"
                      stroke="var(--text-muted)"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span
                    className="tc-mono truncate flex-1"
                    style={{
                      fontSize: "12px",
                      color: "var(--text-primary)",
                    }}
                  >
                    {fd.file.name}
                  </span>
                  {fileNotes.length > 0 && (
                    <StatusChip tone="info">{fileNotes.length}</StatusChip>
                  )}
                  {fd.file.binary ? (
                    <span
                      className="tc-caption shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {t.binary_label}
                    </span>
                  ) : (
                    <>
                      <span
                        className="tc-caption tc-mono tc-num shrink-0"
                        style={{ color: "var(--status-info-ink)" }}
                      >
                        +{fd.file.additions}
                      </span>
                      <span
                        className="tc-caption tc-mono tc-num shrink-0"
                        style={{ color: "var(--status-err-ink)" }}
                      >
                        −{fd.file.deletions}
                      </span>
                      <ChangeBar
                        additions={fd.file.additions}
                        deletions={fd.file.deletions}
                      />
                    </>
                  )}
                </button>
                {expandedFiles.has(fd.file.name) && (
                  <div className="mx-2 my-1 rounded-[var(--radius-card)] bg-[var(--surface-inset)] border border-[var(--divider)] overflow-x-auto overflow-hidden">
                    {changedNotes.length > 0 && (
                      <div className="flex flex-col gap-1.5 border-b border-[var(--divider)] bg-[var(--surface-card)] p-2">
                        {changedNotes.map((mark) => (
                          <div
                            key={mark.id}
                            className="flex items-start justify-between gap-2 rounded-[var(--radius-ctrl)] px-2.5 py-1.5 text-[11px]"
                            style={{
                              backgroundColor: "var(--status-warn-soft)",
                              color: "var(--status-warn-ink)",
                            }}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="font-medium">
                                {CODE_CHANGED_NOTE_NOTICE} (was L{mark.startLine})
                              </div>
                              <div className="mt-0.5 text-[var(--text-primary)]">
                                {mark.note}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label="Remove note"
                              onClick={() => removeNote(worktreePath, mark.id)}
                              className="shrink-0 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
                            >
                              <Trash2 size={12} strokeWidth={1.75} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {fd.file.isImage ? (
                      <div className="px-3 py-3 flex items-start gap-3">
                        {fd.file.imageOld && (
                          <div className="flex flex-col items-center gap-1 flex-1 min-w-0">
                            <span
                              className="text-[11px]"
                              style={{ color: "var(--status-err-ink)" }}
                            >
                              {t.removed}
                            </span>
                            <img
                              src={fd.file.imageOld}
                              alt="old"
                              className="max-w-full max-h-40 rounded border border-[var(--divider)] object-contain"
                              style={{
                                background:
                                  "repeating-conic-gradient(var(--divider) 0% 25%, transparent 0% 50%) 50% / 12px 12px",
                              }}
                            />
                          </div>
                        )}
                        {fd.file.imageOld && fd.file.imageNew && (
                          <span className="text-[13px] text-[var(--text-muted)] self-center">
                            →
                          </span>
                        )}
                        {fd.file.imageNew && (
                          <div className="flex flex-col items-center gap-1 flex-1 min-w-0">
                            <span
                              className="text-[11px]"
                              style={{ color: "var(--status-info-ink)" }}
                            >
                              {fd.file.imageOld ? t.file_new : t.added}
                            </span>
                            <img
                              src={fd.file.imageNew}
                              alt="new"
                              className="max-w-full max-h-40 rounded border border-[var(--divider)] object-contain"
                              style={{
                                background:
                                  "repeating-conic-gradient(var(--divider) 0% 25%, transparent 0% 50%) 50% / 12px 12px",
                              }}
                            />
                          </div>
                        )}
                        {!fd.file.imageOld && !fd.file.imageNew && (
                          <div className="text-[var(--text-muted)] text-center w-full py-2">
                            {t.image_changed}
                          </div>
                        )}
                      </div>
                    ) : fd.file.binary ? (
                      <div className="px-3 py-3 text-[var(--text-muted)] text-center">
                        {t.binary_changed}
                      </div>
                    ) : (
                      <div
                        className="tc-mono py-1.5"
                        style={{
                          width: "fit-content",
                          minWidth: "100%",
                          fontSize: "12px",
                          lineHeight: "var(--leading-relaxed)",
                        }}
                      >
                        {parsedLines.map((pl, i) => {
                          let color = "var(--text-secondary)";
                          let bg = "transparent";
                          if (pl.side === "new") {
                            color = "var(--status-info-ink)";
                            bg = "var(--status-info-soft)";
                          } else if (pl.side === "old") {
                            color = "var(--status-err-ink)";
                            bg = "var(--status-err-soft)";
                          } else if (pl.raw.startsWith("@@")) {
                            color = "var(--accent)";
                          } else if (
                            pl.raw.startsWith("index ") ||
                            pl.raw.startsWith("---") ||
                            pl.raw.startsWith("+++")
                          ) {
                            color = "var(--text-muted)";
                          }

                          const anchoredNotes =
                            pl.side && pl.anchorLine !== null
                              ? fileNotes.filter((mark) => {
                                  const rel = relocationsByNoteId.get(mark.id);
                                  return (
                                    rel &&
                                    rel.status !== "changed" &&
                                    mark.side === pl.side &&
                                    rel.endLine === pl.anchorLine
                                  );
                                })
                              : [];

                          const isComposingHere =
                            pendingDraft !== null &&
                            pendingDraft.filePath === fd.file.name &&
                            pendingDraft.side === pl.side &&
                            pendingDraft.lineNumber === pl.anchorLine;

                          return (
                            <div key={`diff-${i}`}>
                              <div
                                className="group flex items-center gap-1 px-2"
                                style={{ color, backgroundColor: bg }}
                              >
                                {pl.side && pl.anchorLine !== null ? (
                                  <button
                                    type="button"
                                    aria-label={`Add note on ${fd.file.name} line ${pl.anchorLine}`}
                                    title="Add note on this line"
                                    onClick={() => {
                                      setPendingDraft({
                                        filePath: fd.file.name,
                                        side: pl.side!,
                                        lineNumber: pl.anchorLine!,
                                        snippet: pl.text,
                                      });
                                      setDraftText("");
                                    }}
                                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--fill-hover)] text-[var(--text-muted)]"
                                  >
                                    <MessageSquarePlus
                                      size={11}
                                      strokeWidth={1.75}
                                    />
                                  </button>
                                ) : (
                                  <span className="w-4 shrink-0" />
                                )}
                                <span className="whitespace-pre flex-1">
                                  {pl.raw || " "}
                                </span>
                              </div>

                              {anchoredNotes.map((mark) => {
                                const rel = relocationsByNoteId.get(mark.id);
                                return (
                                  <div
                                    key={mark.id}
                                    className="mx-3 my-1 flex items-start justify-between gap-2 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-card)] px-2.5 py-1.5 font-sans text-[12px] text-[var(--text-primary)]"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                                        <span
                                          style={{
                                            fontFamily: "var(--font-mono)",
                                          }}
                                        >
                                          L{rel?.startLine ?? mark.startLine}
                                        </span>
                                        {rel?.status === "moved" && (
                                          <StatusChip tone="info">
                                            Moved from L{mark.startLine}
                                          </StatusChip>
                                        )}
                                        {mark.deliveredAt && (
                                          <StatusChip tone="ok">
                                            Sent {formatClockHHMM(mark.deliveredAt)}
                                          </StatusChip>
                                        )}
                                      </div>
                                      <div className="mt-0.5 whitespace-pre-wrap break-words">
                                        {mark.note}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      aria-label="Delete line note"
                                      onClick={() =>
                                        removeNote(worktreePath, mark.id)
                                      }
                                      className="shrink-0 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
                                    >
                                      <Trash2 size={12} strokeWidth={1.75} />
                                    </button>
                                  </div>
                                );
                              })}

                              {isComposingHere && (
                                <div className="mx-3 my-1.5 flex flex-col gap-2 rounded-[var(--radius-card)] border border-[var(--control-border)] bg-[var(--surface-card)] p-2.5 font-sans">
                                  <div
                                    className="text-[11px] text-[var(--text-muted)]"
                                    style={{ fontFamily: "var(--font-mono)" }}
                                  >
                                    Note on {fd.file.name}:{pendingDraft.lineNumber}
                                  </div>
                                  <TextArea
                                    rows={2}
                                    value={draftText}
                                    onChange={(e) => setDraftText(e.target.value)}
                                    placeholder="Write a note for the agent…"
                                    aria-label="Diff line note"
                                    autoFocus
                                  />
                                  <div className="flex items-center justify-end gap-1.5">
                                    <Button
                                      tone="quiet"
                                      size="sm"
                                      onClick={() => {
                                        setPendingDraft(null);
                                        setDraftText("");
                                      }}
                                    >
                                      Cancel
                                    </Button>
                                    <Button
                                      tone="primary"
                                      size="sm"
                                      disabled={!draftText.trim()}
                                      onClick={handleSaveDraft}
                                    >
                                      Save note
                                    </Button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {menu &&
        createPortal(
          <ContextMenu
            x={menu.x}
            y={menu.y}
            items={editorItems(menu.target)}
            onClose={() => setMenu(null)}
          />,
          document.body,
        )}
    </div>
  );
}
