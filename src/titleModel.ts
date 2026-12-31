import { DEFAULT_CANVAS_NAME } from "./types/workspace";

export const WINDOW_TITLE_DETAIL_MAX = 42;

export function getWorkspaceBaseName(workspacePath: string | null): string | null {
  return workspacePath
    ? workspacePath.split(/[\\/]/).pop()?.replace(/\.(feynest|tacit)$/i, "") ?? null
    : null;
}

export function compactTitlePart(value: string | null | undefined, maxLen = WINDOW_TITLE_DETAIL_MAX): string | null {
  if (!value) return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function pathBaseName(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const base = filePath.split(/[\\/]/).filter(Boolean).pop();
  return compactTitlePart(base);
}

export function urlHostLabel(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return compactTitlePart(parsed.hostname.replace(/^www\./i, "") || url);
  } catch {
    return compactTitlePart(url);
  }
}

export interface WindowTitleInput {
  workdeskName: string | null | undefined;
  workspacePath: string | null;
  dirty: boolean;
  viewLabel: string | null | undefined;
  detailLabel?: string | null | undefined;
  appName?: string;
}

/**
 * Formats the native OS window title:
 *   `<Workdesk> · <View>[ · <Detail>] — Feynest`
 *
 * Uses the active workdesk name (falling back to a saved `.feynest` file name
 * or `"Default"`), never `"Untitled"`. The unsaved `* ` prefix only applies
 * when an explicit `.feynest` file path is open and dirty; auto-saved internal
 * workdesks stay clean.
 */
export function formatWindowTitle(input: WindowTitleInput): string {
  const fileBase = compactTitlePart(getWorkspaceBaseName(input.workspacePath), 48);
  const rawWorkdesk = compactTitlePart(input.workdeskName, 48);
  const workdesk =
    rawWorkdesk && (rawWorkdesk !== DEFAULT_CANVAS_NAME || !fileBase)
      ? rawWorkdesk
      : fileBase ?? rawWorkdesk ?? DEFAULT_CANVAS_NAME;

  const view = compactTitlePart(input.viewLabel, 32);
  const detail = compactTitlePart(input.detailLabel, WINDOW_TITLE_DETAIL_MAX);
  const parts = [workdesk];
  if (view && view.toLowerCase() !== workdesk.toLowerCase()) parts.push(view);
  if (detail && detail.toLowerCase() !== (view ?? "").toLowerCase() && detail.toLowerCase() !== workdesk.toLowerCase()) {
    parts.push(detail);
  }

  const dirtyPrefix = input.workspacePath && input.dirty ? "* " : "";
  const appName = input.appName ?? "Feynest";
  return `${dirtyPrefix}${parts.join(" · ")} — ${appName}`;
}
