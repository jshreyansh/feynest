/**
 * Shared-pair workdesk links & cross-workdesk Manager messaging contracts.
 * Spec: docs/architecture/workdesk-links-and-schedules.md (Section 2).
 *
 * One canonical record per workdesk pair, symmetric by construction:
 * both sides view and edit the exact same link, and unlinking from either
 * side deletes the shared pair record.
 */

export interface WorkdeskAddress {
  /** "self" for this Mac, or a paired hostId for another Mac. */
  hostId: "self" | string;
  workdeskId: string;
}

export type WhoCanStart = "both" | "a_only" | "b_only";
export type ViewerWhoCanStart = "both" | "this_only" | "partner_only";
export type LinkCanSend = "messages_only" | "messages_and_followups";
export type LinkWhenAsleep = "ask" | "wake" | "hold";

export const WHO_CAN_START: readonly WhoCanStart[] = ["both", "a_only", "b_only"];
export const VIEWER_WHO_CAN_START: readonly ViewerWhoCanStart[] = ["both", "this_only", "partner_only"];
export const LINK_CAN_SEND: readonly LinkCanSend[] = ["messages_only", "messages_and_followups"];
export const LINK_WHEN_ASLEEP: readonly LinkWhenAsleep[] = ["ask", "wake", "hold"];

export interface WorkdeskLink {
  id: string;
  a: WorkdeskAddress;
  b: WorkdeskAddress;
  whoCanStart: WhoCanStart;
  canSend: LinkCanSend;
  whenAsleep: LinkWhenAsleep;
  createdAt: number;
  updatedAt: number;
  updatedByHost: string;
}

export interface WorkdeskLinksFile {
  version: 1;
  links: WorkdeskLink[];
}

export type WorkdeskPartnerStatus = "online" | "asleep" | "offline";

export interface WorkdeskLinkView {
  id: string;
  link: WorkdeskLink;
  self: WorkdeskAddress;
  partner: WorkdeskAddress;
  partnerName: string;
  partnerHostName: string;
  partnerStatus: WorkdeskPartnerStatus;
  whoCanStart: ViewerWhoCanStart;
  canSend: LinkCanSend;
  whenAsleep: LinkWhenAsleep;
  canStartFromHere: boolean;
  canSendFollowupsFromHere: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WorkdeskLinkTarget {
  address: WorkdeskAddress;
  name: string;
  hostName: string;
  status: WorkdeskPartnerStatus;
  linked: boolean;
  linkId?: string;
}

export type WorkdeskMessageStatus =
  | "sent"
  | "asleep"
  | "held"
  | "waking"
  | "working"
  | "replied"
  | "failed";

export interface WorkdeskMessageArtifactRef {
  id?: string;
  title: string;
  kind?: string;
  path?: string;
}

export interface WorkdeskMessageCard {
  id: string;
  linkId: string;
  from: WorkdeskAddress;
  to: WorkdeskAddress;
  fromLabel: string;
  toLabel: string;
  body: string;
  attachments?: WorkdeskMessageArtifactRef[];
  status: WorkdeskMessageStatus;
  reply?: string;
  replyArtifacts?: WorkdeskMessageArtifactRef[];
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateWorkdeskLinkInput {
  fromWorkdeskId: string;
  partner: WorkdeskAddress;
  whoCanStart?: ViewerWhoCanStart;
  canSend?: LinkCanSend;
  whenAsleep?: LinkWhenAsleep;
  /** Must be true: creating a link always requires explicit user consent. */
  userApproved: boolean;
}

export interface UpdateWorkdeskLinkInput {
  linkId: string;
  viewerWorkdeskId: string;
  whoCanStart?: ViewerWhoCanStart;
  canSend?: LinkCanSend;
  whenAsleep?: LinkWhenAsleep;
}

export interface SendWorkdeskMessageInput {
  fromWorkdeskId: string;
  to: WorkdeskAddress;
  body: string;
  attachments?: WorkdeskMessageArtifactRef[];
}

export type WorkdeskLinksResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; code?: string };

export class WorkdeskLinkError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "WorkdeskLinkError";
    this.code = code;
  }
}

const SAFE_SEGMENT = /^[A-Za-z0-9._:-]{1,128}$/;

export function normalizeHostId(hostId: string | undefined | null): string {
  const trimmed = typeof hostId === "string" ? hostId.trim() : "";
  return trimmed || "self";
}

export function normalizeWorkdeskAddress(addr: WorkdeskAddress): WorkdeskAddress {
  return {
    hostId: normalizeHostId(addr.hostId),
    workdeskId: addr.workdeskId.trim(),
  };
}

export function formatWorkdeskAddress(addr: WorkdeskAddress): string {
  const norm = normalizeWorkdeskAddress(addr);
  return `${norm.hostId}:${norm.workdeskId}`;
}

export function sameWorkdeskAddress(a: WorkdeskAddress, b: WorkdeskAddress): boolean {
  return (
    normalizeHostId(a.hostId) === normalizeHostId(b.hostId) &&
    a.workdeskId.trim() === b.workdeskId.trim()
  );
}

export function compareWorkdeskAddress(a: WorkdeskAddress, b: WorkdeskAddress): number {
  const ka = formatWorkdeskAddress(a);
  const kb = formatWorkdeskAddress(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

export function normalizeLinkEndpoints(
  first: WorkdeskAddress,
  second: WorkdeskAddress,
): { a: WorkdeskAddress; b: WorkdeskAddress; swapped: boolean } {
  const na = normalizeWorkdeskAddress(first);
  const nb = normalizeWorkdeskAddress(second);
  if (sameWorkdeskAddress(na, nb)) {
    throw new WorkdeskLinkError("A workdesk cannot be linked to itself.", "self_link");
  }
  if (compareWorkdeskAddress(na, nb) <= 0) {
    return { a: na, b: nb, swapped: false };
  }
  return { a: nb, b: na, swapped: true };
}

export function deterministicLinkId(first: WorkdeskAddress, second: WorkdeskAddress): string {
  const { a, b } = normalizeLinkEndpoints(first, second);
  return `link:${formatWorkdeskAddress(a)}__${formatWorkdeskAddress(b)}`;
}

export function viewerSideOf(link: WorkdeskLink, viewer: WorkdeskAddress): "a" | "b" | null {
  if (sameWorkdeskAddress(link.a, viewer)) return "a";
  if (sameWorkdeskAddress(link.b, viewer)) return "b";
  return null;
}

export function canonicalWhoCanStartForViewer(
  link: WorkdeskLink,
  viewer: WorkdeskAddress,
): ViewerWhoCanStart | null {
  const side = viewerSideOf(link, viewer);
  if (!side) return null;
  if (link.whoCanStart === "both") return "both";
  if (side === "a") return link.whoCanStart === "a_only" ? "this_only" : "partner_only";
  return link.whoCanStart === "b_only" ? "this_only" : "partner_only";
}

export function viewerWhoCanStartToCanonical(
  link: Pick<WorkdeskLink, "a" | "b">,
  viewer: WorkdeskAddress,
  viewerRule: ViewerWhoCanStart,
): WhoCanStart {
  if (viewerRule === "both") return "both";
  const side = sameWorkdeskAddress(link.a, viewer)
    ? "a"
    : sameWorkdeskAddress(link.b, viewer)
      ? "b"
      : null;
  if (!side) {
    throw new WorkdeskLinkError("Viewer is not part of this workdesk link.", "not_member");
  }
  if (side === "a") return viewerRule === "this_only" ? "a_only" : "b_only";
  return viewerRule === "this_only" ? "b_only" : "a_only";
}

export function canViewerStart(link: WorkdeskLink, viewer: WorkdeskAddress): boolean {
  const rule = canonicalWhoCanStartForViewer(link, viewer);
  return rule === "both" || rule === "this_only";
}

export function canViewerSendFollowup(link: WorkdeskLink, viewer: WorkdeskAddress): boolean {
  return canViewerStart(link, viewer) && link.canSend === "messages_and_followups";
}

export function projectLinkForViewer(
  link: WorkdeskLink,
  viewer: WorkdeskAddress,
  meta: {
    partnerName: string;
    partnerHostName: string;
    partnerStatus: WorkdeskPartnerStatus;
  },
): WorkdeskLinkView | null {
  const side = viewerSideOf(link, viewer);
  if (!side) return null;
  const self = side === "a" ? link.a : link.b;
  const partner = side === "a" ? link.b : link.a;
  const whoCanStart = canonicalWhoCanStartForViewer(link, viewer)!;
  return {
    id: link.id,
    link,
    self,
    partner,
    partnerName: meta.partnerName,
    partnerHostName: meta.partnerHostName,
    partnerStatus: meta.partnerStatus,
    whoCanStart,
    canSend: link.canSend,
    whenAsleep: link.whenAsleep,
    canStartFromHere: canViewerStart(link, viewer),
    canSendFollowupsFromHere: canViewerSendFollowup(link, viewer),
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function parseWorkdeskAddress(raw: unknown): WorkdeskAddress {
  if (!isRecord(raw)) {
    throw new WorkdeskLinkError("Invalid workdesk address.", "invalid_address");
  }
  const hostId = normalizeHostId(typeof raw.hostId === "string" ? raw.hostId : "self");
  const workdeskId = typeof raw.workdeskId === "string" ? raw.workdeskId.trim() : "";
  if (!SAFE_SEGMENT.test(hostId) || !SAFE_SEGMENT.test(workdeskId)) {
    throw new WorkdeskLinkError("Workdesk address contains invalid identifiers.", "invalid_address");
  }
  return { hostId, workdeskId };
}

export function parseWorkdeskLink(raw: unknown): WorkdeskLink {
  if (!isRecord(raw)) {
    throw new WorkdeskLinkError("Invalid workdesk link record.", "invalid_link");
  }
  const rawA = parseWorkdeskAddress(raw.a);
  const rawB = parseWorkdeskAddress(raw.b);
  const { a, b, swapped } = normalizeLinkEndpoints(rawA, rawB);
  const id = deterministicLinkId(a, b);
  let whoCanStart: WhoCanStart = WHO_CAN_START.includes(raw.whoCanStart as WhoCanStart)
    ? (raw.whoCanStart as WhoCanStart)
    : "both";
  if (swapped) {
    whoCanStart =
      whoCanStart === "a_only" ? "b_only" : whoCanStart === "b_only" ? "a_only" : "both";
  }
  const canSend: LinkCanSend = LINK_CAN_SEND.includes(raw.canSend as LinkCanSend)
    ? (raw.canSend as LinkCanSend)
    : "messages_and_followups";
  const whenAsleep: LinkWhenAsleep = LINK_WHEN_ASLEEP.includes(raw.whenAsleep as LinkWhenAsleep)
    ? (raw.whenAsleep as LinkWhenAsleep)
    : "ask";
  const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
  const updatedByHost =
    typeof raw.updatedByHost === "string" && raw.updatedByHost.trim()
      ? raw.updatedByHost.trim()
      : "self";
  return {
    id,
    a,
    b,
    whoCanStart,
    canSend,
    whenAsleep,
    createdAt,
    updatedAt,
    updatedByHost,
  };
}

export function parseWorkdeskLinksFile(raw: unknown): WorkdeskLinksFile {
  if (!isRecord(raw) || !Array.isArray(raw.links)) {
    return { version: 1, links: [] };
  }
  const byId = new Map<string, WorkdeskLink>();
  for (const item of raw.links) {
    try {
      const parsed = parseWorkdeskLink(item);
      const prev = byId.get(parsed.id);
      if (!prev || parsed.updatedAt >= prev.updatedAt) {
        byId.set(parsed.id, parsed);
      }
    } catch {
      // Skip malformed entry without dropping valid links.
    }
  }
  return { version: 1, links: [...byId.values()] };
}
