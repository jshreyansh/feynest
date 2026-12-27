import { MESSAGE_ID } from "../../../../shared/chat-outbox";
import type { MobileCommand } from "../../../../shared/mobile-protocol";
import type { PendingSend } from "./macLink";

/**
 * Messages this phone has that its Mac hasn't said it saved, kept until it does: closing the app
 * doesn't lose one. Sealed with the same key as everything sent to that Mac.
 */
export interface SendCacheStore {
  read(macId: string): string | null;
  write(macId: string, sealed: string): void;
  clear(macId: string): void;
}

export type SendCommand = Extract<MobileCommand, { type: "send" }>;

export interface OutgoingSend {
  terminalId: string;
  pending: PendingSend;
  cmd: SendCommand;
  /** It left the phone once. With the id it carries, a Mac that has it already only answers again. */
  tried: boolean;
  /** Tried, and the connection went before the answer came. */
  unanswered?: boolean;
}

interface Sealer {
  seal(macId: string, plaintext: string): { iv: string; ct: string };
  open(macId: string, box: { iv: string; ct: string }): string | null;
}

/** The phone's settings aren't for whole photos: past this, the words are kept without them. */
const MAX_SEALED_CHARS = 450_000;
export const PHOTOS_LOST = "The app closed before this went, and its photos weren't kept.";

const withoutPhotos = (o: OutgoingSend): OutgoingSend => {
  if (!o.cmd.attachments?.length) return o;
  const { attachments: _photos, ...cmd } = o.cmd;
  return { ...o, cmd, pending: { ...o.pending, pictures: [], state: "failed", error: PHOTOS_LOST } };
};

export function saveSends(store: SendCacheStore, keys: Sealer, macId: string, sends: readonly OutgoingSend[]): void {
  try {
    if (sends.length === 0) return store.clear(macId);
    const sealed = (list: readonly OutgoingSend[]) => JSON.stringify(keys.seal(macId, JSON.stringify({ v: 1, sends: list })));
    const whole = sealed(sends);
    store.write(macId, whole.length <= MAX_SEALED_CHARS ? whole : sealed(sends.map(withoutPhotos)));
  } catch {
    // Still on screen and in memory; only closing the app would lose it.
  }
}

export function readSavedSends(store: SendCacheStore, keys: Sealer, macId: string): OutgoingSend[] {
  try {
    const sealed = store.read(macId);
    const text = sealed ? keys.open(macId, JSON.parse(sealed) as { iv: string; ct: string }) : null;
    const file = text ? (JSON.parse(text) as { v?: unknown; sends?: unknown }) : null;
    if (file?.v !== 1 || !Array.isArray(file.sends)) return [];
    return (file.sends as OutgoingSend[]).filter(
      (o) => typeof o?.terminalId === "string" && o.cmd?.type === "send" && typeof o.cmd.text === "string" && typeof o.pending?.localId === "string" && MESSAGE_ID.test(o.pending.localId) && Array.isArray(o.pending.pictures),
    );
  } catch {
    return [];
  }
}
