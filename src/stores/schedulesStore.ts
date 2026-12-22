import { create } from "zustand";
import {
  describeCronExpression,
  type CreateScheduleInput,
  type DiscoveredNativeSchedule,
  type ScheduleDefinition,
  type ScheduleRun,
  type SchedulesResult,
  type UpdateScheduleInput,
} from "../../shared/schedules";

/**
 * The active workdesk's schedules, their runs, and the schedules set up in
 * other tools. Nothing here is the truth: each change goes to the main
 * process, which runs them, and comes back as an event.
 */
interface SchedulesState {
  activeWorkdeskId: string | null;
  schedules: ScheduleDefinition[];
  /** Newest first. Missing until a schedule's runs are loaded. */
  runsBySchedule: Record<string, ScheduleRun[]>;
  nativeSchedules: DiscoveredNativeSchedule[];
  /** The schedule whose page is open in Tasks. */
  openScheduleId: string | null;
  loading: boolean;
  runningIds: Record<string, boolean>;
  error: string | null;
  load: (workdeskId: string) => Promise<void>;
  loadRuns: (workdeskId: string, scheduleId: string) => Promise<void>;
  readLog: (workdeskId: string, scheduleId: string, runId: string) => Promise<SchedulesResult<{ runId: string; log: string; truncated: boolean }>>;
  createSchedule: (input: CreateScheduleInput) => Promise<ScheduleDefinition | null>;
  updateSchedule: (workdeskId: string, scheduleId: string, patch: UpdateScheduleInput) => Promise<ScheduleDefinition | null>;
  removeSchedule: (workdeskId: string, scheduleId: string) => Promise<boolean>;
  runNow: (workdeskId: string, scheduleId: string) => Promise<ScheduleRun | null>;
  discoverNative: () => Promise<void>;
  moveNative: (workdeskId: string, nativeId: string) => Promise<{ schedule: ScheduleDefinition; disableHint: string } | null>;
  openSchedule: (id: string | null) => void;
  /** Follows changes while `workdeskId` is the active one. Returns the way to stop. */
  subscribe: (workdeskId: string) => () => void;
}

const api = () => (typeof window === "undefined" ? undefined : window.feynest?.schedules);

const UNAVAILABLE = "Schedules aren't available right now.";

async function ask<X>(call: Promise<SchedulesResult<X>> | undefined): Promise<SchedulesResult<X>> {
  if (!call) return { ok: false, error: UNAVAILABLE };
  return call.catch((err): SchedulesResult<X> => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
}

/** An answer to a call and its event can cross: a finished run never goes back to running. */
function putRun(runs: readonly ScheduleRun[], run: ScheduleRun): ScheduleRun[] {
  const had = runs.find((r) => r.id === run.id);
  const kept = had && had.status !== "running" && run.status === "running" ? had : run;
  return [...runs.filter((r) => r.id !== run.id), kept].sort((a, b) => b.startedAt - a.startedAt);
}

const putSchedule = (schedules: readonly ScheduleDefinition[], schedule: ScheduleDefinition): ScheduleDefinition[] =>
  schedules.some((s) => s.id === schedule.id) ? schedules.map((s) => (s.id === schedule.id ? schedule : s)) : [...schedules, schedule];

/** Run now answers when the run is over: until then it is running, whatever is loaded. */
const starting = new Set<string>();
const isRunning = (scheduleId: string, runs: readonly ScheduleRun[]) => starting.has(scheduleId) || runs.some((r) => r.status === "running");

/** Only the latest load may write its answer. */
let loads = 0;

export const useSchedulesStore = create<SchedulesState>((set, get) => {
  const takeRun = (run: ScheduleRun) =>
    set((s) => {
      const runs = putRun(s.runsBySchedule[run.scheduleId] ?? [], run);
      return {
        runsBySchedule: { ...s.runsBySchedule, [run.scheduleId]: runs },
        runningIds: { ...s.runningIds, [run.scheduleId]: isRunning(run.scheduleId, runs) },
      };
    });

  return {
    activeWorkdeskId: null,
    schedules: [],
    runsBySchedule: {},
    nativeSchedules: [],
    openScheduleId: null,
    loading: false,
    runningIds: {},
    error: null,

    load: async (workdeskId) => {
      const turn = ++loads;
      set(
        get().activeWorkdeskId === workdeskId
          ? { loading: true }
          : { activeWorkdeskId: workdeskId, schedules: [], runsBySchedule: {}, runningIds: {}, openScheduleId: null, loading: true, error: null },
      );
      const schedules = api();
      if (!schedules) {
        set({ loading: false });
        return;
      }
      const result = await ask(schedules.list(workdeskId));
      if (turn !== loads) return;
      if (!result.ok) {
        set({ loading: false, error: result.error });
        return;
      }
      set((s) => ({
        loading: false,
        error: null,
        schedules: result.value,
        runningIds: Object.fromEntries(result.value.map((x) => [x.id, x.lastRunStatus === "running" || starting.has(x.id) || !!s.runningIds[x.id]])),
      }));
    },

    loadRuns: async (workdeskId, scheduleId) => {
      const schedules = api();
      if (!schedules) return;
      const since = Date.now();
      const result = await ask(schedules.runs(workdeskId, scheduleId));
      if (get().activeWorkdeskId !== workdeskId) return;
      if (!result.ok) {
        set({ error: result.error });
        return;
      }
      set((s) => {
        // Keep what started or finished while the list was being fetched.
        const ids = new Set(result.value.map((r) => r.id));
        const runs = (s.runsBySchedule[scheduleId] ?? []).filter((r) => (ids.has(r.id) ? r.status !== "running" : r.startedAt >= since)).reduce(putRun, [...result.value]);
        runs.sort((a, b) => b.startedAt - a.startedAt);
        return {
          runsBySchedule: { ...s.runsBySchedule, [scheduleId]: runs },
          runningIds: { ...s.runningIds, [scheduleId]: isRunning(scheduleId, runs) },
        };
      });
    },

    readLog: (workdeskId, scheduleId, runId) => ask(api()?.readLog(workdeskId, scheduleId, runId)),

    createSchedule: async (input) => {
      const result = await ask(api()?.create(input));
      if (!result.ok) {
        set({ error: result.error });
        return null;
      }
      if (get().activeWorkdeskId === input.workdeskId) set((s) => ({ error: null, schedules: putSchedule(s.schedules, result.value) }));
      return result.value;
    },

    updateSchedule: async (workdeskId, scheduleId, patch) => {
      const result = await ask(api()?.update(workdeskId, scheduleId, patch));
      if (!result.ok) {
        set({ error: result.error });
        return null;
      }
      if (get().activeWorkdeskId === workdeskId) set((s) => ({ error: null, schedules: putSchedule(s.schedules, result.value) }));
      return result.value;
    },

    removeSchedule: async (workdeskId, scheduleId) => {
      const result = await ask(api()?.remove(workdeskId, scheduleId));
      if (!result.ok) {
        set({ error: result.error });
        return false;
      }
      if (get().activeWorkdeskId === workdeskId) {
        set((s) => {
          const { [scheduleId]: _runs, ...runsBySchedule } = s.runsBySchedule;
          const { [scheduleId]: _running, ...runningIds } = s.runningIds;
          return {
            error: null,
            schedules: s.schedules.filter((x) => x.id !== scheduleId),
            runsBySchedule,
            runningIds,
            openScheduleId: s.openScheduleId === scheduleId ? null : s.openScheduleId,
          };
        });
      }
      return true;
    },

    runNow: async (workdeskId, scheduleId) => {
      const schedules = api();
      if (!schedules || get().runningIds[scheduleId] || starting.has(scheduleId)) return null;
      starting.add(scheduleId);
      set((s) => ({ error: null, runningIds: { ...s.runningIds, [scheduleId]: true } }));
      const result = await ask(schedules.runNow(workdeskId, scheduleId));
      starting.delete(scheduleId);
      if (get().activeWorkdeskId !== workdeskId) return result.ok ? result.value : null;
      if (result.ok) {
        takeRun(result.value);
        return result.value;
      }
      set((s) => ({ error: result.error, runningIds: { ...s.runningIds, [scheduleId]: isRunning(scheduleId, s.runsBySchedule[scheduleId] ?? []) } }));
      return null;
    },

    discoverNative: async () => {
      const schedules = api();
      if (!schedules) return;
      const result = await ask(schedules.discoverNative());
      set(result.ok ? { nativeSchedules: result.value } : { error: result.error });
    },

    moveNative: async (workdeskId, nativeId) => {
      const result = await ask(api()?.moveNative(workdeskId, nativeId));
      if (!result.ok) {
        set({ error: result.error });
        return null;
      }
      if (get().activeWorkdeskId === workdeskId) set((s) => ({ error: null, schedules: putSchedule(s.schedules, result.value.schedule) }));
      return result.value;
    },

    openSchedule: (openScheduleId) => set({ openScheduleId }),

    subscribe: (workdeskId) => {
      const schedules = api();
      if (!schedules) return () => {};
      const stops = [
        schedules.onChanged(() => {
          if (get().activeWorkdeskId === workdeskId) void get().load(workdeskId);
        }),
        schedules.onRunChanged((run) => {
          if (get().activeWorkdeskId !== workdeskId || run.workdeskId !== workdeskId) return;
          takeRun(run);
          // Its next run, last result and any auto-pause changed with it.
          if (run.status !== "running") void get().load(workdeskId);
        }),
      ];
      return () => {
        stops.forEach((stop) => stop());
        // Unwatched, a run can finish unseen: the next look asks again.
        if (get().activeWorkdeskId === workdeskId) set({ runningIds: {}, runsBySchedule: {} });
      };
    },
  };
});

/* ---------- how schedules read ---------- */

/** "0 * * * *" is hourly too, though the shared words only know the "*\/1" way to write it. */
export const cadenceOf = (cron: string): string => describeCronExpression(cron.trim().replace(/^(\d+)\s+\*\s+\*\s+\*\s+\*$/, "$1 */1 * * *"));

const AGENT_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", hermes: "Hermes", manager: "Manager" };
export const agentNameOf = (cli: string): string => AGENT_NAMES[cli] ?? cli;

/** Found by its name or its prompt, in the folder the board is narrowed to ("" is no folder). */
export function scheduleMatches(schedule: Pick<ScheduleDefinition, "title" | "prompt" | "folder">, query: string, folder: string | null): boolean {
  if (folder === "" ? !!schedule.folder : folder !== null && schedule.folder !== folder) return false;
  const q = query.trim().toLowerCase();
  return !q || [schedule.title, schedule.prompt].some((s) => s.toLowerCase().includes(q));
}
