/** Narrow renderer ↔ native-menu contract. The main process owns every action. */
export const MENU_VIEWS = ["manager", "canvas", "grid", "tasks", "memory", "artifacts", "usage"] as const;
export type MenuView = typeof MENU_VIEWS[number];
export type NativeMenuCommand =
  | { kind: "switch-workdesk"; id: string }
  | { kind: "view"; view: MenuView }
  | { kind: "new-workdesk" | "new-task" | "command-palette" | "settings" };

export const DEFAULT_MENU_LABELS = {
  workdesk: "Workdesk",
  newWorkdesk: "New Workdesk…",
  openFolder: "Open Folder…",
  manager: "Manager",
  canvas: "Canvas",
  grid: "Grid",
  tasks: "Tasks",
  memory: "Memory",
  artifacts: "Artifacts",
  usage: "Usage",
  commandPalette: "Command Palette",
  newTask: "New Task",
  settings: "Settings…",
};
export type NativeMenuLabels = { [K in keyof typeof DEFAULT_MENU_LABELS]: string };
export interface NativeMenuState {
  workdesks: { id: string; name: string }[];
  activeWorkdeskId: string;
  labels: NativeMenuLabels;
}

/** Reject malformed IPC rather than silently letting a webview build app menus. */
export function readNativeMenuState(value: unknown): NativeMenuState | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<NativeMenuState>;
  const word = (x: unknown, limit: number): x is string => typeof x === "string" && x.length > 0 && x.length <= limit && !/[\u0000-\u001f\u007f]/.test(x);
  if (!word(v.activeWorkdeskId, 500) || !Array.isArray(v.workdesks) || v.workdesks.length > 500 || !v.labels || typeof v.labels !== "object") return null;
  const workdesks: NativeMenuState["workdesks"] = [];
  const ids = new Set<string>();
  for (const desk of v.workdesks) {
    if (!desk || !word(desk.id, 500) || !word(desk.name, 500) || ids.has(desk.id)) return null;
    ids.add(desk.id);
    workdesks.push({ id: desk.id, name: desk.name });
  }
  if (!ids.has(v.activeWorkdeskId)) return null;
  const labels = {} as NativeMenuLabels;
  for (const key of Object.keys(DEFAULT_MENU_LABELS) as (keyof NativeMenuLabels)[]) {
    if (!word(v.labels[key], 100)) return null;
    labels[key] = v.labels[key];
  }
  return { workdesks, activeWorkdeskId: v.activeWorkdeskId, labels };
}
