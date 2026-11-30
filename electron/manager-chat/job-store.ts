import fs from "node:fs";
import path from "node:path";
import { JOB_ID, MAX_JOBS, cutOffAll, type ChatJob } from "../../shared/chat-jobs";

/** Main-owned, bounded metadata. Output remains with the agent; no commands are restored. */
export function chatJobStore(file: string, log: (line: string) => void, now = () => new Date()) {
  const chats = new Map<string, { jobs: ChatJob[]; updatedAt: string }>();
  try {
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (saved?.version !== 1 || !Array.isArray(saved.chats)) throw new Error("invalid job state format");
      for (const entry of saved.chats.slice(-200)) {
        if (typeof entry.terminalId !== "string" || !JOB_ID.test(entry.terminalId) || !Array.isArray(entry.jobs)) continue;
        const jobs = entry.jobs.filter(validJob).slice(-MAX_JOBS) as ChatJob[];
        chats.set(entry.terminalId, { jobs: cutOffAll(jobs, now().toISOString(), "restart"), updatedAt: entry.updatedAt });
      }
    }
  } catch (error) { log(`[chat jobs] Could not restore saved jobs: ${String(error)}`); }
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ version: 1, chats: [...chats].map(([terminalId, entry]) => ({ terminalId, ...entry })) }), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch (error) { log(`[chat jobs] Could not save job state: ${String(error)}`); }
  };
  return {
    get: (id: string): ChatJob[] => (chats.get(id)?.jobs ?? []).map((j) => ({ ...j })),
    set: (id: string, jobs: readonly ChatJob[]) => {
      chats.delete(id);
      chats.set(id, { jobs: jobs.map((j) => ({ ...j })), updatedAt: now().toISOString() });
      while (chats.size > 200) chats.delete(chats.keys().next().value!);
      save();
    },
    delete: (id: string) => { if (chats.delete(id)) save(); },
  };
}

function validJob(value: unknown): value is ChatJob {
  if (!value || typeof value !== "object") return false;
  const job = value as ChatJob;
  return typeof job.id === "string" && JOB_ID.test(job.id) && typeof job.name === "string" &&
    ["shell", "monitor", "agent", "workflow", "other"].includes(job.kind) &&
    ["running", "done", "failed", "stopped"].includes(job.state) && typeof job.canStop === "boolean" &&
    (job.outputFile === undefined || typeof job.outputFile === "string");
}
