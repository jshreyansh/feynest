import type { BrowserApproval, BrowserLevel, SiteRule } from "../../shared/browser-permission";
import type { SceneDocument } from "./scene";
import type { BrowserIdentityProvenance } from "../../shared/browser-profile-import";
import type { ChatInputOverride } from "../../shared/chat-delivery";

export interface WorkspaceCanvas {
  id: string;
  name: string;
  createdAt: number;
  scene: SceneDocument;
  /** Terminal id of the agent currently holding the "workspace manager"
   * role for this canvas — a designation, not a node type. See
   * docs/workspace_project_manager.md. Null/absent when unassigned. */
  workspaceManagerTerminalId?: string | null;
  /**
   * Which profile agents work as on this canvas. Asked once, the first time an
   * agent needs a browser here — never during import, which is global and
   * one-off and so cannot answer a per-canvas question.
   *
   * Absent means unanswered, which is what makes the prompt appear. Null is
   * different and deliberate: it records that the question was asked and
   * dismissed, so it is not re-asked on every action.
   */
  agentDefaultIdentityId?: string | null;
  /**
   * Every agent name given on this workdesk, closed agents' too, so none is
   * given twice ("Claude 3" never comes back). src/tasks/agentNames.ts.
   */
  agentNamesUsed?: string[];
  /**
   * How freely agents act in browser tiles here, unless an agent or a tile has
   * its own (shared/browser-permission.ts). Absent: Ask for big steps.
   */
  browserAgentLevel?: BrowserLevel;
  /** One agent's level on every tile here, by terminal id: overrides the workdesk's. */
  browserAgentLevels?: Record<string, BrowserLevel>;
  /**
   * Steps the person allowed "always on this site", for any agent here
   * (scope "site"; src/browser/browserApprovals.ts). Main reads them before
   * asking; the person takes them back from the tile's level switch.
   */
  browserSiteApprovals?: BrowserApproval[];
  /**
   * How agents act on a site here, by host ("docs.google.com"), whatever the
   * workdesk's level (shared/browser-permission.ts siteRuleFor). Banks and
   * payment sites start Look only without one.
   */
  browserSiteRules?: Record<string, SiteRule>;
}

/** A named, persistent browser session (cookie jar) a browser card can be
 * assigned to. Cards sharing an identity share login state; different
 * identities never leak into each other. No credentials are stored here —
 * just the label for a Chromium session partition. */
export interface BrowserIdentity {
  id: string;
  name: string;
  createdAt: number;
  /** Last time a browser was opened with this profile; survives closing its tiles. */
  lastOpenedAt?: number;
  provenance?: BrowserIdentityProvenance;
  /**
   * Whether agents may act as this profile. Restricts agents only — the user
   * can always open a node on any profile themselves, which is the asymmetry
   * that lets a personal mailbox stay one click away for its owner and out of
   * reach for an agent.
   *
   * Absent means allowed: profiles imported before this existed keep working,
   * and the product decision is that a first agent task hitting a permission
   * wall is worse than the alternative. The toggle sits on the import result
   * row so the choice is made while reviewing each profile.
   */
  agentAllowed?: boolean;
}

/** Absent means allowed; see `agentAllowed`. */
export function isAgentAllowed(identity: { agentAllowed?: boolean }): boolean {
  return identity.agentAllowed !== false;
}

export interface WorkspaceDocument {
  version: 3;
  activeCanvasId: string;
  canvases: WorkspaceCanvas[];
  identities: BrowserIdentity[];
  activeIdentityId: string;
  /**
   * Message boxes the user pointed at, per host — see
   * src/stores/chatInputOverrideStore.ts. Absent in every save from before
   * reply delivery existed, and absent whenever the heuristic has never been
   * wrong, which is the common case.
   */
  chatInputOverrides?: ChatInputOverride[];
}

export const DEFAULT_CANVAS_NAME = "Default";
export const DEFAULT_IDENTITY_ID = "identity-default";
/**
 * The built-in profile holds no one's session. It was called "Default", which
 * made the signed-out one sound like the correct choice — and it collided with
 * Chrome's own `Default` profile directory, so an unnamed Chrome profile
 * imported as "Default 2" while the empty one kept the good name.
 */
export const DEFAULT_IDENTITY_NAME = "Guest";
