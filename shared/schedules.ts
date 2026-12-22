/**
 * Hybrid Scheduled Tasks contracts, 5-field cron parser, and guardrails.
 * Spec: docs/architecture/workdesk-links-and-schedules.md (Section 3).
 *
 * 1 Schedule -> N ScheduleRuns persisted under:
 *   ~/.feynest/schedules/<workdeskId>/<scheduleId>/schedule.json
 *   ~/.feynest/schedules/<workdeskId>/<scheduleId>/runs/<runId>.json
 *   ~/.feynest/schedules/<workdeskId>/<scheduleId>/runs/<runId>.log
 */

export type ScheduleWorkspaceMode = "read_only" | "worktree";
export type SchedulePermissionProfile = "read_only_report" | "edit_in_worktree" | "full_access";
export type ScheduleBoardRule = "quiet_unless_findings" | "always_post";
export type ScheduleRunTrigger = "cron" | "catch_up" | "manual_run_now" | "on_done";
export type ScheduleRunStatus =
  | "preflight_skipped"
  | "running"
  | "clean"
  | "needs_review"
  | "failed"
  | "timed_out";

export const SCHEDULE_WORKSPACE_MODES: readonly ScheduleWorkspaceMode[] = ["read_only", "worktree"];
export const SCHEDULE_PERMISSION_PROFILES: readonly SchedulePermissionProfile[] = [
  "read_only_report",
  "edit_in_worktree",
  "full_access",
];
export const SCHEDULE_BOARD_RULES: readonly ScheduleBoardRule[] = [
  "quiet_unless_findings",
  "always_post",
];

export const DEFAULT_SCHEDULE_TIMEOUT_MS = 15 * 60_000;
export const MIN_SCHEDULE_TIMEOUT_MS = 15_000;
export const MAX_SCHEDULE_TIMEOUT_MS = 60 * 60_000;
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;
export const CATCH_UP_WINDOW_MS = 7 * 24 * 60 * 60_000;

export interface ScheduleAgentConfig {
  cli: "claude" | "codex" | "antigravity" | "manager" | string;
  model?: string;
}

export interface ScheduleDefinition {
  id: string;
  workdeskId: string;
  /** Host-pinned owner so Personal Mac and Work Mac never double-fire. */
  hostId: string;
  title: string;
  prompt: string;
  /** Standard 5-field cron expression: min hour dom month dow. */
  cron: string;
  timezone: string;
  folder?: string | null;
  agent: ScheduleAgentConfig;
  enabled: boolean;
  pausedReason?: string;
  workspaceMode: ScheduleWorkspaceMode;
  permissionProfile: SchedulePermissionProfile;
  timeoutMs: number;
  overlapPolicy: "skip";
  maxConsecutiveFailures: number;
  consecutiveFailures: number;
  boardRule: ScheduleBoardRule;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastRunStatus?: ScheduleRunStatus;
  createdAt: number;
  updatedAt: number;
}

export interface ScheduleRunReport {
  summary: string;
  findings?: string[];
  artifacts?: string[];
  diffRef?: string;
  tokensUsed?: number;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  workdeskId: string;
  hostId: string;
  trigger: ScheduleRunTrigger;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  status: ScheduleRunStatus;
  report: ScheduleRunReport | null;
  logPath: string;
  linkedTaskId?: string;
  preflightReason?: string;
  /** When trigger === "catch_up", the earliest missed firing time within the 7-day window. */
  ranLateFrom?: number;
}

export interface DiscoveredNativeSchedule {
  id: string;
  source: "claude" | "antigravity" | "hermes" | "codex";
  title: string;
  prompt: string;
  cron: string;
  timezone?: string;
  folder?: string;
  sourcePath: string;
  disableHint: string;
}

export interface CreateScheduleInput {
  workdeskId: string;
  hostId?: string;
  title: string;
  prompt: string;
  cron: string;
  timezone?: string;
  folder?: string | null;
  agent?: ScheduleAgentConfig;
  enabled?: boolean;
  workspaceMode?: ScheduleWorkspaceMode;
  permissionProfile?: SchedulePermissionProfile;
  timeoutMs?: number;
  maxConsecutiveFailures?: number;
  boardRule?: ScheduleBoardRule;
}

export interface UpdateScheduleInput {
  title?: string;
  prompt?: string;
  cron?: string;
  timezone?: string;
  folder?: string | null;
  agent?: ScheduleAgentConfig;
  enabled?: boolean;
  pausedReason?: string | null;
  workspaceMode?: ScheduleWorkspaceMode;
  permissionProfile?: SchedulePermissionProfile;
  timeoutMs?: number;
  maxConsecutiveFailures?: number;
  boardRule?: ScheduleBoardRule;
}

export type SchedulesResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; code?: string };

export class ScheduleError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ScheduleError";
    this.code = code;
  }
}

export interface ParsedCron {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseCronField(field: string, min: number, max: number, wrapSevenToZero = false): Set<number> {
  const result = new Set<number>();
  const parts = field.split(",");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) throw new ScheduleError(`Invalid cron field "${field}".`, "invalid_cron");
    const [rangePart, stepPart] = trimmed.split("/");
    if (trimmed.split("/").length > 2) {
      throw new ScheduleError(`Invalid cron step "${trimmed}".`, "invalid_cron");
    }
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) {
      throw new ScheduleError(`Invalid cron step "${trimmed}".`, "invalid_cron");
    }
    let start = min;
    let end = max;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [loStr, hiStr] = rangePart.split("-");
      start = Number(loStr);
      end = Number(hiStr);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
        throw new ScheduleError(`Invalid cron range "${trimmed}".`, "invalid_cron");
      }
    } else {
      start = Number(rangePart);
      end = stepPart === undefined ? start : max;
      if (!Number.isInteger(start)) {
        throw new ScheduleError(`Invalid cron value "${trimmed}".`, "invalid_cron");
      }
    }
    if (start < min || end > (wrapSevenToZero ? max + 1 : max)) {
      throw new ScheduleError(`Cron value out of bounds in "${trimmed}".`, "invalid_cron");
    }
    for (let v = start; v <= end; v += step) {
      result.add(wrapSevenToZero && v === 7 ? 0 : v);
    }
  }
  if (result.size === 0) {
    throw new ScheduleError(`Empty cron field "${field}".`, "invalid_cron");
  }
  return result;
}

export function parseCronExpression(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new ScheduleError("Cron expression must have 5 fields (minute hour day month weekday).", "invalid_cron");
  }
  const [minF, hourF, domF, monF, dowF] = fields;
  const parsed = {
    minute: parseCronField(minF, 0, 59),
    hour: parseCronField(hourF, 0, 23),
    dayOfMonth: parseCronField(domF, 1, 31),
    month: parseCronField(monF, 1, 12),
    dayOfWeek: parseCronField(dowF, 0, 6, true),
    domWildcard: domF === "*",
    dowWildcard: dowF === "*",
  };
  if(parsed.dowWildcard && ![...parsed.month].some(m => [...parsed.dayOfMonth].some(d => d <= new Date(Date.UTC(2000,m,0)).getUTCDate()))) throw new ScheduleError("Cron has no valid calendar date.", "invalid_cron");
  return parsed;
}

const formatters = new Map<string,Intl.DateTimeFormat>();
function zonedDateParts(ms: number, timezone: string): {
  minute: number;
  hour: number;
  day: number;
  month: number;
  year: number;
  dow: number;
} {
  try {
    let dtf = formatters.get(timezone);
    if(!dtf) { dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour12: false,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
    });
    formatters.set(timezone,dtf); }
    const parts = dtf.formatToParts(new Date(ms));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const rawHour = Number(get("hour"));
    return {
      minute: Number(get("minute")),
      hour: rawHour === 24 ? 0 : rawHour,
      day: Number(get("day")),
      month: Number(get("month")),
      year: Number(get("year")),
      dow: weekdayMap[get("weekday")] ?? new Date(ms).getDay(),
    };
  } catch {
    const d = new Date(ms);
    return {
      minute: d.getMinutes(),
      hour: d.getHours(),
      day: d.getDate(),
      month: d.getMonth() + 1,
      year: d.getFullYear(),
      dow: d.getDay(),
    };
  }
}

export function matchesCronAt(parsed: ParsedCron, ms: number, timezone: string): boolean {
  const p = zonedDateParts(ms, timezone);
  if (!parsed.minute.has(p.minute)) return false;
  if (!parsed.hour.has(p.hour)) return false;
  if (!parsed.month.has(p.month)) return false;
  const domMatch = parsed.dayOfMonth.has(p.day);
  const dowMatch = parsed.dayOfWeek.has(p.dow);
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}

/**
 * Computes the next firing epoch ms strictly after `afterMs`.
 * Jumps over nonmatching calendar days, hours and minutes.
 */
export function nextCronTime(cron: string, afterMs: number, timezone = defaultTimezone()): number | null {
  const parsed = parseCronExpression(cron);
  // Start at the next whole minute strictly after afterMs.
  let cursor = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const limit = cursor + 366 * 24 * 60 * 60_000;
  while (cursor <= limit) {
    if (matchesCronAt(parsed, cursor, timezone)) return cursor;
    const p=zonedDateParts(cursor,timezone);
    const dayMatches=parsed.domWildcard ? (parsed.dowWildcard || parsed.dayOfWeek.has(p.dow)) : parsed.dowWildcard ? parsed.dayOfMonth.has(p.day) : parsed.dayOfMonth.has(p.day) || parsed.dayOfWeek.has(p.dow);
    if(!parsed.month.has(p.month)) cursor += Math.max(60-p.minute, (new Date(Date.UTC(p.year,p.month,0)).getUTCDate()-p.day+1)*1440-p.hour*60-p.minute-180)*60_000;
    else if(!dayMatches) cursor += Math.max(60-p.minute, 24*60-p.hour*60-p.minute-180)*60_000;
    else if(!parsed.hour.has(p.hour)) cursor += (60-p.minute)*60_000;
    else cursor += 60_000;
  }
  return null;
}

export function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Human-friendly cadence summary for calm Mac/iPhone display. */
export function describeCronExpression(cron: string): string {
  const trimmed = cron.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) return trimmed;
  const [min, hour, dom, mon, dow] = parts;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (/^\*\/(\d+)$/.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    const step = Number(min.slice(2));
    return step === 1 ? "Every minute" : `Every ${step} minutes`;
  }
  if (/^\d+$/.test(min) && /^\*\/(\d+)$/.test(hour) && dom === "*" && mon === "*" && dow === "*") {
    const step = Number(hour.slice(2));
    return step === 1 ? `Hourly at :${pad(Number(min))}` : `Every ${step} hours`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*") {
    const time = `${pad(Number(hour))}:${pad(Number(min))}`;
    if (dow === "*") return `Daily at ${time}`;
    if (dow === "1-5") return `Weekdays at ${time}`;
    if (dow === "0,6" || dow === "6,0") return `Weekends at ${time}`;
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    if (/^\d+$/.test(dow)) {
      const idx = Number(dow) % 7;
      return `Every ${dayNames[idx]} at ${time}`;
    }
  }
  return trimmed;
}

export function sanitizeScheduleId(raw: string): string {
  const clean = raw.trim().replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80);
  if (!clean) throw new ScheduleError("Invalid schedule id.", "invalid_id");
  return clean;
}
