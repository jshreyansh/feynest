/** Poll only while the workdesk is visible and focused; regain always refreshes. */
export function startWorktreePolling(options: {
  active: () => boolean;
  rescan: () => void;
  window: Pick<Window, "addEventListener" | "removeEventListener">;
  document: Pick<Document, "addEventListener" | "removeEventListener">;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}) {
  const set = options.setTimer ?? setTimeout;
  const clear = options.clearTimer ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    if (timer !== undefined) clear(timer);
    timer = undefined;
    if (!options.active()) return;
    options.rescan();
    timer = set(refresh, 5000);
  };
  options.window.addEventListener("focus", refresh);
  options.window.addEventListener("blur", refresh);
  options.document.addEventListener("visibilitychange", refresh);
  refresh();
  return () => {
    if (timer !== undefined) clear(timer);
    options.window.removeEventListener("focus", refresh);
    options.window.removeEventListener("blur", refresh);
    options.document.removeEventListener("visibilitychange", refresh);
  };
}
