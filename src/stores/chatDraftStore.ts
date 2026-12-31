import { useCallback } from "react";
import { create } from "zustand";
import type { ChatAttachmentInfo } from "../../shared/chat-events";
import type { ChatReplyQuote } from "../../shared/chat-reply";

/**
 * Unsent chat drafts (text + attachments) keyed by chat/composer id.
 *
 * Kept in a shared store rather than component-local `useState` so drafts and
 * attachments survive switching Grid tabs, switching Canvas <-> Grid,
 * detaching or minimizing panels, switching Chat <-> Terminal mode, switching
 * workdesks, and switching between the resting manager pill and docked chat.
 *
 * Text drafts also persist across reloads in `localStorage`. Attachments
 * persist in `sessionStorage` so they survive renderer reloads while the main
 * process holds their ids, without carrying stale ids across a full app quit.
 */

const TEXT_STORAGE_KEY = "feynest.chatDrafts.v1";
const ATTACHMENT_STORAGE_KEY = "feynest.chatDraftAttachments.v1";
const MAX_STORED_DRAFTS = 100;
const MAX_DRAFT_CHARS = 50_000;
const SAVE_DEBOUNCE_MS = 200;

const EMPTY_ATTACHMENTS: ChatAttachmentInfo[] = [];

function getLocalStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function getSessionStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return (globalThis as { sessionStorage?: Storage }).sessionStorage ?? null;
  } catch {
    return null;
  }
}

function loadStoredTexts(): Record<string, string> {
  try {
    const raw = getLocalStorage()?.getItem(TEXT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    let count = 0;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (count >= MAX_STORED_DRAFTS) break;
      if (typeof key === "string" && key && typeof value === "string" && value.length > 0) {
        out[key] = value.length > MAX_DRAFT_CHARS ? value.slice(0, MAX_DRAFT_CHARS) : value;
        count += 1;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function isAttachmentInfo(value: unknown): value is ChatAttachmentInfo {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    typeof v.name === "string" &&
    typeof v.path === "string" &&
    typeof v.kind === "string" &&
    typeof v.size === "number"
  );
}

function loadStoredAttachments(): Record<string, ChatAttachmentInfo[]> {
  try {
    const raw = getSessionStorage()?.getItem(ATTACHMENT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ChatAttachmentInfo[]> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || !Array.isArray(value)) continue;
      const valid = value.filter(isAttachmentInfo);
      if (valid.length > 0) out[key] = valid;
    }
    return out;
  } catch {
    return {};
  }
}

function writeTextsNow(texts: Record<string, string>): void {
  try {
    const entries = Object.entries(texts)
      .filter(([k, v]) => k.length > 0 && v.length > 0)
      .slice(-MAX_STORED_DRAFTS)
      .map(([k, v]) => [k, v.length > MAX_DRAFT_CHARS ? v.slice(0, MAX_DRAFT_CHARS) : v] as const);
    getLocalStorage()?.setItem(TEXT_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage full or unavailable; in-memory drafts still hold for this session.
  }
}

function writeAttachmentsNow(attachments: Record<string, ChatAttachmentInfo[]>): void {
  try {
    const entries = Object.entries(attachments).filter(([k, v]) => k.length > 0 && v.length > 0);
    getSessionStorage()?.setItem(ATTACHMENT_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage full or unavailable; in-memory attachments still hold for this session.
  }
}

let pendingTextSave: ReturnType<typeof setTimeout> | null = null;

function scheduleTextSave(): void {
  if (pendingTextSave !== null) clearTimeout(pendingTextSave);
  pendingTextSave = setTimeout(() => {
    pendingTextSave = null;
    writeTextsNow(useChatDraftStore.getState().texts);
  }, SAVE_DEBOUNCE_MS);
}

export function flushChatDraftPersistence(): void {
  if (pendingTextSave !== null) {
    clearTimeout(pendingTextSave);
    pendingTextSave = null;
  }
  const { texts, attachments } = useChatDraftStore.getState();
  writeTextsNow(texts);
  writeAttachmentsNow(attachments);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", flushChatDraftPersistence);
  window.addEventListener("pagehide", flushChatDraftPersistence);
}
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushChatDraftPersistence();
  });
}

export type DraftTextUpdater = string | ((prev: string) => string);

interface ChatDraftStore {
  texts: Record<string, string>;
  attachments: Record<string, ChatAttachmentInfo[]>;
  replies: Record<string, ChatReplyQuote>;
  busyCounts: Record<string, number>;
  setText: (key: string, next: DraftTextUpdater) => void;
  setReplyTo: (key: string, quote: ChatReplyQuote | null) => void;
  appendAttachments: (key: string, items: readonly ChatAttachmentInfo[], max?: number) => void;
  removeAttachment: (key: string, id: string) => void;
  clearAttachments: (key: string) => void;
  clearDraft: (key: string) => void;
  beginAttach: (key: string) => void;
  endAttach: (key: string) => void;
  drop: (key: string) => void;
}

export const useChatDraftStore = create<ChatDraftStore>((set) => ({
  texts: loadStoredTexts(),
  attachments: loadStoredAttachments(),
  replies: {},
  busyCounts: {},

  setReplyTo: (key, quote) => {
    if (!key) return;
    set((state) => {
      if (!quote) {
        if (!(key in state.replies)) return state;
        const { [key]: _removed, ...rest } = state.replies;
        return { replies: rest };
      }
      return { replies: { ...state.replies, [key]: quote } };
    });
  },

  setText: (key, next) => {
    if (!key) return;
    let changed = false;
    set((state) => {
      const prev = state.texts[key] ?? "";
      const value = typeof next === "function" ? next(prev) : next;
      if (value === prev) return state;
      changed = true;
      if (!value) {
        if (!(key in state.texts)) return state;
        const { [key]: _removed, ...rest } = state.texts;
        return { texts: rest };
      }
      return { texts: { ...state.texts, [key]: value } };
    });
    if (changed) scheduleTextSave();
  },

  appendAttachments: (key, items, max = 20) => {
    if (!key || items.length === 0) return;
    set((state) => {
      const prev = state.attachments[key] ?? [];
      const seen = new Set(prev.map((a) => a.id));
      const merged = [...prev];
      for (const item of items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
      const next = merged.slice(0, max);
      const attachments = { ...state.attachments, [key]: next };
      writeAttachmentsNow(attachments);
      return { attachments };
    });
  },

  removeAttachment: (key, id) => {
    if (!key) return;
    set((state) => {
      const prev = state.attachments[key];
      if (!prev) return state;
      const next = prev.filter((a) => a.id !== id);
      if (next.length === prev.length) return state;
      let attachments: Record<string, ChatAttachmentInfo[]>;
      if (next.length === 0) {
        const { [key]: _removed, ...rest } = state.attachments;
        attachments = rest;
      } else {
        attachments = { ...state.attachments, [key]: next };
      }
      writeAttachmentsNow(attachments);
      return { attachments };
    });
  },

  clearAttachments: (key) => {
    if (!key) return;
    set((state) => {
      if (!(key in state.attachments)) return state;
      const { [key]: _removed, ...rest } = state.attachments;
      writeAttachmentsNow(rest);
      return { attachments: rest };
    });
  },

  clearDraft: (key) => {
    if (!key) return;
    let textChanged = false;
    set((state) => {
      const hasText = key in state.texts;
      const hasAtt = key in state.attachments;
      const hasReply = key in state.replies;
      if (!hasText && !hasAtt && !hasReply) return state;
      textChanged = hasText;
      const { [key]: _t, ...texts } = state.texts;
      const { [key]: _a, ...attachments } = state.attachments;
      const { [key]: _r, ...replies } = state.replies;
      if (hasAtt) writeAttachmentsNow(attachments);
      return { texts, attachments, replies };
    });
    if (textChanged) {
      if (pendingTextSave !== null) {
        clearTimeout(pendingTextSave);
        pendingTextSave = null;
      }
      writeTextsNow(useChatDraftStore.getState().texts);
    }
  },

  beginAttach: (key) => {
    if (!key) return;
    set((state) => ({
      busyCounts: { ...state.busyCounts, [key]: (state.busyCounts[key] ?? 0) + 1 },
    }));
  },

  endAttach: (key) => {
    if (!key) return;
    set((state) => {
      const count = (state.busyCounts[key] ?? 0) - 1;
      if (count <= 0) {
        if (!(key in state.busyCounts)) return state;
        const { [key]: _removed, ...rest } = state.busyCounts;
        return { busyCounts: rest };
      }
      return { busyCounts: { ...state.busyCounts, [key]: count } };
    });
  },

  drop: (key) => {
    if (!key) return;
    let textChanged = false;
    set((state) => {
      const hasText = key in state.texts;
      const hasAtt = key in state.attachments;
      const hasReply = key in state.replies;
      const hasBusy = key in state.busyCounts;
      if (!hasText && !hasAtt && !hasReply && !hasBusy) return state;
      textChanged = hasText;
      const { [key]: _t, ...texts } = state.texts;
      const { [key]: _a, ...attachments } = state.attachments;
      const { [key]: _r, ...replies } = state.replies;
      const { [key]: _b, ...busyCounts } = state.busyCounts;
      if (hasAtt) writeAttachmentsNow(attachments);
      return { texts, attachments, replies, busyCounts };
    });
    if (textChanged) {
      if (pendingTextSave !== null) {
        clearTimeout(pendingTextSave);
        pendingTextSave = null;
      }
      writeTextsNow(useChatDraftStore.getState().texts);
    }
  },
}));

/** Shared draft text for a chat or task composer, keyed by stable id. */
export function useChatDraftText(
  key: string | null,
): [string, (next: DraftTextUpdater) => void] {
  const text = useChatDraftStore((s) => (key ? s.texts[key] ?? "" : ""));
  const setText = useCallback(
    (next: DraftTextUpdater) => {
      if (!key) return;
      useChatDraftStore.getState().setText(key, next);
    },
    [key],
  );
  return [text, setText];
}

export function useChatDraftAttachments(key: string | null): ChatAttachmentInfo[] {
  return useChatDraftStore((s) => (key ? s.attachments[key] ?? EMPTY_ATTACHMENTS : EMPTY_ATTACHMENTS));
}

export function useChatDraftAttachBusy(key: string | null): boolean {
  return useChatDraftStore((s) => (key ? (s.busyCounts[key] ?? 0) > 0 : false));
}

export function useChatDraftReply(key: string | null): [ChatReplyQuote | null, (quote: ChatReplyQuote | null) => void] {
  const quote = useChatDraftStore((s) => (key ? s.replies[key] ?? null : null));
  const setQuote = useCallback(
    (next: ChatReplyQuote | null) => {
      if (!key) return;
      useChatDraftStore.getState().setReplyTo(key, next);
    },
    [key],
  );
  return [quote, setQuote];
}
