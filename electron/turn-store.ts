import fs from "node:fs";
import path from "node:path";
import type { SavedTurn } from "./turn-clock";

/**
 * Keeps each terminal's turn number across app restarts, so it never goes
 * back: a watch or a delegation saved against turn 7 must not take a later
 * launch's turn 1 for older work.
 */

const SAVE_MS = 200;
/** Terminals that were closed long ago drop off the end. */
const MAX_TERMINALS = 2_000;

function isTime(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isSaved(value: unknown): value is SavedTurn {
  if (!value || typeof value !== "object") return false;
  const turn = value as Record<string, unknown>;
  return Number.isSafeInteger(turn.seq) && (turn.seq as number) >= 0 && isTime(turn.startedAt) && isTime(turn.endedAt) &&
    typeof turn.open === "boolean" && typeof turn.byPrompt === "boolean";
}

export class TurnStore {
  private readonly turns = new Map<string, SavedTurn>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly file: string, private readonly log: (line: string) => void = () => {}) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: unknown; turns?: unknown };
      if (raw?.version !== 1 || !raw.turns || typeof raw.turns !== "object") throw new Error("unknown format");
      for (const [id, turn] of Object.entries(raw.turns)) if (isSaved(turn)) this.turns.set(id, turn);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") log(`[turns] couldn't read saved turn numbers: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  get(terminalId: string): SavedTurn | null {
    return this.turns.get(terminalId) ?? null;
  }

  set(terminalId: string, turn: SavedTurn): void {
    // Newest last, so the oldest are the ones dropped.
    this.turns.delete(terminalId);
    this.turns.set(terminalId, turn);
    for (const id of this.turns.keys()) {
      if (this.turns.size <= MAX_TERMINALS) break;
      this.turns.delete(id);
    }
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), SAVE_MS);
    this.timer.unref?.();
  }

  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, turns: Object.fromEntries(this.turns) }), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (error) {
      this.log(`[turns] couldn't save turn numbers: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
