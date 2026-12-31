import { useEffect, useMemo, useState } from "react";
import { useManagerTranscript } from "../../stores/managerChatStore";
import { traySubagents, type TraySubagents } from "./subagentModel";
import { useJobBarUi } from "./useJobBar";

/** What the tray remembers a put-away failure by, among the jobs put away. */
const PUT_AWAY = "subagent:";
const NONE: readonly string[] = [];

export const dismissSubagent = (terminalId: string, runId: string): void => useJobBarUi.getState().dismiss(terminalId, [`${PUT_AWAY}${runId}`]);

/** The subagents the tray shows now. Finished ones leave by themselves a few seconds after the last ends. */
export function useTraySubagents(terminalId: string, now: number): TraySubagents {
  const { subagentRuns } = useManagerTranscript(terminalId);
  const dismissed = useJobBarUi((s) => s.dismissed[terminalId] ?? NONE);
  const [passed, setPassed] = useState(0);
  const at = Math.max(now, passed);
  const view = useMemo(
    () => traySubagents(subagentRuns, at, new Set(dismissed.filter((k) => k.startsWith(PUT_AWAY)).map((k) => k.slice(PUT_AWAY.length)))),
    [subagentRuns, dismissed, at],
  );
  const { nextAt } = view;
  useEffect(() => {
    if (nextAt === null) return;
    const timer = window.setTimeout(() => setPassed(Date.now()), Math.max(0, nextAt - Date.now()) + 20);
    return () => window.clearTimeout(timer);
  }, [nextAt]);
  return view;
}
