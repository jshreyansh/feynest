import type { TerminalTelemetrySnapshot } from "../../shared/telemetry";
import { useTerminalRuntimeStore } from "./terminalRuntimeStore";

type Terminals = ReturnType<typeof useTerminalRuntimeStore.getState>["terminals"];
type TelemetryById = ReadonlyMap<string, TerminalTelemetrySnapshot | null>;

let last: { terminals: Terminals; byId: TelemetryById } | null = null;

/** Each terminal's telemetry. The same map until one changes, however often a preview, mode or copy mark does. */
export function telemetryById(terminals: Terminals): TelemetryById {
  if (last?.terminals === terminals) return last.byId;
  const was = last?.byId;
  const entries = Object.entries(terminals);
  const same = was?.size === entries.length && entries.every(([id, runtime]) => was.has(id) && was.get(id) === runtime.telemetry);
  last = { terminals, byId: same ? was : new Map(entries.map(([id, runtime]) => [id, runtime.telemetry])) };
  return last.byId;
}

export function useTelemetryById(): TelemetryById {
  return useTerminalRuntimeStore((s) => telemetryById(s.terminals));
}
