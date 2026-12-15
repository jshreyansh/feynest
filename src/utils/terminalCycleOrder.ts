/**
 * Pure terminal cycling helper for ⌘] / ⌘[ (T-90).
 *
 * Whenever any tiles on the workdesk are starred, ⌘] / ⌘[ cycle through
 * starred tiles directly without needing to switch the hidden ⌘G focus level.
 * When no tiles are starred, they cycle through all tiles.
 */

export interface CycleTerminalRef {
  projectId: string;
  worktreeId: string;
  terminalId: string;
}

export function selectTerminalCycleList<T extends CycleTerminalRef>(
  all: readonly T[],
  starred: readonly T[],
): readonly T[] {
  return starred.length > 0 ? starred : all;
}

export function stepTerminalCycleIndex(
  length: number,
  currentIndex: number,
  direction: "next" | "prev",
): number {
  if (length <= 0) return -1;
  if (direction === "next") {
    return currentIndex === -1 ? 0 : (currentIndex + 1) % length;
  }
  return currentIndex <= 0 ? length - 1 : currentIndex - 1;
}
