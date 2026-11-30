import { contextPolicy, type ContextPolicy } from "../../shared/chat-context";
import fs from "fs";
import path from "path";
import type { ChatAgent } from "./chat-engine";

/**
 * The permission mode last picked for each agent's chats, in one small
 * file, so a new chat (or one after a restart) starts in it instead of the
 * agent's default and doesn't ask for what the person already let it do.
 */
type Kept = Partial<Record<ChatAgent, string>> & { chats?: Record<string, string>; contexts?: Record<string, ContextPolicy> };

/** Chats remembered; the oldest picks go first. */
const MAX_CHATS = 200;

export function chatModeStore(file: string) {
  const read = (): Kept => {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object") return {};
      const kept = parsed as Kept;
      const chats = kept.chats && typeof kept.chats === "object" ? Object.fromEntries(Object.entries(kept.chats).filter(([, m]) => typeof m === "string")) : undefined;
      return { ...kept, ...(chats ? { chats } : {}) };
    } catch {
      return {};
    }
  };
  let kept = read();
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(kept));
    } catch {
      // Not kept for next launch; this chat is in it all the same.
    }
  };
  return {
    getContext: (id: string): ContextPolicy | null => contextPolicy(kept.contexts?.[id]),
    setContext: (id: string, policy: ContextPolicy): void => {
      const valid = contextPolicy(policy);
      if (!valid) throw new Error("Invalid context policy");
      const contexts = { ...kept.contexts };
      delete contexts[id]; contexts[id] = valid;
      for (const old of Object.keys(contexts).slice(0, -MAX_CHATS)) delete contexts[old];
      const next = { ...kept, contexts };
      // A failed save must not tell the person their preference will survive restart.
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const staging = `${file}.context-${process.pid}.tmp`;
      fs.writeFileSync(staging, JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(staging, file);
      kept = next;
    },
    get: (agent: ChatAgent): string | null => (typeof kept[agent] === "string" ? kept[agent] : null),
    set: (agent: ChatAgent, mode: string): void => {
      if (kept[agent] === mode) return;
      kept = { ...kept, [agent]: mode };
      save();
    },
    /** The mode one chat was set to (T-11): it starts in it again after a restart, Full access included. */
    getChat: (terminalId: string): string | null => kept.chats?.[terminalId] ?? null,
    setChat: (terminalId: string, mode: string | null): void => {
      const chats = { ...kept.chats };
      if ((chats[terminalId] ?? null) === mode) return;
      delete chats[terminalId];
      if (mode) chats[terminalId] = mode;
      const ids = Object.keys(chats);
      for (const id of ids.slice(0, Math.max(0, ids.length - MAX_CHATS))) delete chats[id];
      kept = { ...kept, chats };
      save();
    },
  };
}
