import type { PairInvite } from "../../../../shared/mobile-protocol";

/**
 * Reads the feynest://pair link from the Mac's QR code. The same checks as
 * shared/mobile-protocol.ts parsePairInvite, without URL/URLSearchParams,
 * which React Native only half supports.
 */
export function readPairLink(link: string): PairInvite | null {
  const m = /^feynest:\/\/\/?pair\/?\?(.*)$/i.exec(link.trim());
  if (!m) return null;
  const q: Record<string, string> = {};
  for (const pair of m[1].split("&")) {
    if (!pair) continue;
    const i = pair.indexOf("=");
    const k = i < 0 ? pair : pair.slice(0, i);
    const v = i < 0 ? "" : pair.slice(i + 1);
    try {
      q[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " "));
    } catch {
      return null;
    }
  }
  const invite: PairInvite = {
    macId: q.m ?? "",
    macName: q.n || "Mac",
    code: q.c ?? "",
    roomId: q.r ?? "",
    invite: q.t ?? "",
    relayUrl: q.u ?? "",
    ...(q.ch === "dev" ? { channel: "dev" } : {}),
  };
  if (!invite.macId || !invite.code || !/^[A-Za-z0-9_-]{43}$/.test(invite.roomId)) return null;
  if (invite.invite.length < 16 || invite.invite.length > 128 || !/^https:\/\/[^\s/]+/.test(invite.relayUrl)) return null;
  return invite;
}

/** "abcd 2345" → "ABCD-2345", as the Mac shows it. */
export function normaliseCode(code: string): string {
  const raw = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}
