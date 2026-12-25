import { randomUUID } from "node:crypto";
import type { ActivityDelta, ActivitySnapshot, PublishedActivity, StampedActivity, WatchConfidence } from "../shared/agent-activity";

/**
 * The one published copy of what every agent is doing, on every workdesk,
 * open or not. Readers take a snapshot and then the changes to it. Each change
 * has the next revision, so a reader that misses one can tell, and asks again.
 * It carries states and names only: no prompt, reply, path or command.
 */

export interface PublishedFacts {
  workdeskId: string | null;
  confidence: WatchConfidence;
  tool?: string;
}

export interface ActivityPublisherDeps {
  /** Every agent there is now. */
  agents(): readonly string[];
  /** Null when it's gone. */
  activityOf(terminalId: string): StampedActivity | null;
  factsOf(terminalId: string): PublishedFacts;
  send(delta: ActivityDelta): void;
  /** Changes within this time go out together. */
  coalesceMs?: number;
  epoch?: string;
  log?(line: string): void;
}

const COALESCE_MS = 50;

/** A tool's name. What a process scan found instead is a whole command line, which never leaves the main process. */
const TOOL_NAME = /^[A-Za-z][\w.:-]{0,99}$/;

export class ActivityPublisher {
  readonly epoch: string;
  private rev = 0;
  private readonly items = new Map<string, { item: PublishedActivity; key: string }>();
  private readonly dirty = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(private readonly deps: ActivityPublisherDeps) {
    this.epoch = deps.epoch ?? randomUUID();
  }

  /** Something about this agent may have changed. */
  touch(terminalId: string): void {
    if (this.closed) return;
    this.dirty.add(terminalId);
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.deps.coalesceMs ?? COALESCE_MS);
    this.timer.unref?.();
  }

  /** Looks at every agent again: some moved workdesk, or the computer slept. */
  touchAll(): void {
    for (const id of this.items.keys()) this.touch(id);
    for (const id of this.deps.agents()) this.touch(id);
  }

  /** What is true now. Changes not sent yet go out first, so the revision covers them. */
  snapshot(): ActivitySnapshot {
    if (!this.closed) {
      for (const id of this.items.keys()) this.dirty.add(id);
      for (const id of this.deps.agents()) this.dirty.add(id);
      this.flush();
    }
    return { epoch: this.epoch, rev: this.rev, items: [...this.items.values()].map(({ item }) => item) };
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const changed: PublishedActivity[] = [];
    const removed: string[] = [];
    for (const id of this.dirty) {
      const item = this.read(id);
      const before = this.items.get(id);
      if (!item) {
        if (before) {
          this.items.delete(id);
          removed.push(id);
        }
        continue;
      }
      const key = JSON.stringify(item);
      if (before?.key === key) continue;
      this.items.set(id, { item, key });
      changed.push(item);
    }
    this.dirty.clear();
    if (changed.length === 0 && removed.length === 0) return;
    this.rev += 1;
    try {
      this.deps.send({ epoch: this.epoch, rev: this.rev, changed, removed });
    } catch (error) {
      // The reader sees the gap at the next one, and asks for a snapshot.
      this.deps.log?.(`[activity] couldn't send revision ${this.rev}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  dispose(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private read(terminalId: string): PublishedActivity | null {
    const activity = this.deps.activityOf(terminalId);
    if (!activity) return null;
    const { workdeskId, confidence, tool } = this.deps.factsOf(terminalId);
    const { work } = activity;
    return {
      terminalId,
      workdeskId,
      life: activity.life,
      turn: activity.turn,
      // A job's name can be its command line, so only how many there are goes out.
      work: work.state === "holding" ? { state: "holding", jobs: work.jobs.map((job) => ({ name: "", class: job.class })) } : work,
      confidence,
      ...(tool && TOOL_NAME.test(tool) ? { tool } : {}),
    };
  }
}
