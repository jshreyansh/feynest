/**
 * The rules for answering a manager's permission from the phone.
 *
 * - A question can be answered by voice or tap, unless it is secret: those
 *   are answered on the Mac.
 * - A permission is allowed once, never "always", and never with a change of
 *   permission mode (the phone has no command for that at all).
 * - By voice: the Mac hands out the exact words to read back and a one-time
 *   token; the allow counts only if the speech transcript (the recogniser's,
 *   not the model's) holds the confirm word and no "no", "don't" or "stop".
 * - A risky permission (deletes, pushes to main, deploys, payments, messages
 *   to other people, secrets) needs a tap and Face ID, which the Mac checks
 *   by a signature from a key the phone can only use after Face ID.
 * - A deny is always allowed, any way.
 */

import type { MobileApprovalAsk, RiskKind, Via } from "../../shared/mobile-protocol";
import { MOBILE_LIMITS, VOICE_CONFIRM_WORD } from "../../shared/mobile-protocol";

/** The command a tool will run, if it runs one, as one string. */
export function commandOf(input: unknown): string | null {
  if (!input || typeof input !== "object") return typeof input === "string" ? input : null;
  const o = input as Record<string, unknown>;
  for (const key of ["command", "cmd", "script"]) {
    const v = o[key];
    if (typeof v === "string") return v;
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return (v as string[]).join(" ");
  }
  return null;
}

function pathOf(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  for (const key of ["file_path", "path", "notebook_path", "filePath"]) {
    if (typeof o[key] === "string") return o[key] as string;
  }
  return null;
}

function urlOf(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const v = (input as Record<string, unknown>).url;
  return typeof v === "string" ? v : null;
}

const DELETE_CMD = [
  /\brm\s+(-[a-z]*\s+)*-[a-z]*[rf]/i,
  /\brm\s+.*\*/,
  /\brmdir\b/,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+branch\s+-D\b/,
  /\bgit\s+push\b.*\s--delete\b/,
  /\bgit\s+push\b.*\s:\S+/,
  /\bdrop\s+(table|database|schema)\b/i,
  /\btruncate\s+table\b/i,
  /\bdelete\s+from\b/i,
  /\bfind\b.*\s-delete\b/,
  /\bshred\b/,
  /\bdd\s+if=/,
  /\bmkfs\b/,
];

const PUSH_MAIN_CMD = [
  /\bgit\s+push\b.*(\s|:)(main|master|production|prod|release)\b/,
  /\bgit\s+push\b.*\s(-f|--force|--force-with-lease)\b/,
  /\bgh\s+pr\s+merge\b/,
  /\bgh\s+api\b.*\/merge\b/,
];

const DEPLOY_CMD = [
  /\bvercel\b.*--prod\b/,
  /\bnetlify\s+deploy\b.*--prod\b/,
  /\bfly(ctl)?\s+deploy\b/,
  /\bkubectl\s+(apply|delete|rollout|scale)\b/,
  /\bterraform\s+(apply|destroy)\b/,
  /\bpulumi\s+(up|destroy)\b/,
  /\beas\s+(submit|update)\b/,
  /\b(npm|pnpm|yarn)\s+publish\b/,
  /\bcargo\s+publish\b/,
  /\bgh\s+release\s+create\b/,
  /\bfirebase\s+deploy\b/,
  /\bsupabase\s+(db\s+push|functions\s+deploy)\b/,
  /\bwrangler\s+(deploy|publish)\b/,
  /\bdocker\s+push\b/,
  /\bheroku\b/,
  /\baws\s+\S+\s+(delete|terminate|put|create|update)/,
  /\bgcloud\b.*\b(deploy|delete)\b/,
  /\bxcrun\s+altool\b/,
  /\bfastlane\b/,
];

const PAYMENT_CMD = [/api\.stripe\.com/i, /\bstripe\s+(charges|payment|payouts|transfers|refunds)/i, /api\.razorpay\.com/i, /paypal\.com/i];

const MESSAGE_CMD = [
  /\bgh\s+(issue|pr)\s+(comment|create|review)\b/,
  /hooks\.slack\.com/i,
  /discord(app)?\.com\/api\/webhooks/i,
  /api\.telegram\.org/i,
  /\b(sendmail|mail|mutt)\b\s/,
  /api\.twilio\.com/i,
];

const SECRET_PATH = /(^|\/)(\.env(\.[\w-]+)?|id_rsa|id_ed25519|\.npmrc|\.netrc|\.pgpass|credentials(\.json)?|\.aws\/|\.ssh\/|\.gnupg\/|.*\.pem|.*\.p12|.*\.key)$/i;
const SECRET_CMD = [
  /\bsecurity\s+find-(generic|internet)-password\b/,
  /\b(printenv|env)\s*($|\|)/,
  /(^|\s|\/)\.env(\.[\w-]+)?(\s|$)/,
  /\.ssh\//,
  /\.aws\/credentials/,
  /\bgh\s+auth\s+token\b/,
  /\bop\s+(read|item\s+get)\b/,
];

const MCP_PAYMENT = /(pay|payment|charge|refund|invoice|payout|transfer|checkout|purchase|order)/i;
const MCP_MESSAGE = /(send|post|reply|message|email|mail|slack|tweet|publish|comment|dm|notify|invite|forward|share)/i;
const MCP_DELETE = /(delete|remove|trash|destroy|drop|purge|archive)/i;
const MCP_DEPLOY = /(deploy|release|rollout|promote|merge)/i;

/** Why a permission is risky, or null. The first match wins, most serious first. */
export function riskOf(toolName: string, input: unknown): RiskKind | null {
  const cmd = commandOf(input);
  const file = pathOf(input);
  if (cmd) {
    if (DELETE_CMD.some((r) => r.test(cmd))) return "delete";
    if (PUSH_MAIN_CMD.some((r) => r.test(cmd))) return "push_main";
    if (DEPLOY_CMD.some((r) => r.test(cmd))) return "deploy";
    if (PAYMENT_CMD.some((r) => r.test(cmd))) return "payment";
    if (MESSAGE_CMD.some((r) => r.test(cmd))) return "message";
    if (SECRET_CMD.some((r) => r.test(cmd))) return "secret";
  }
  if (file && SECRET_PATH.test(file)) return "secret";
  if (toolName.startsWith("mcp__") || toolName.includes("__")) {
    const verb = toolName.split("__").slice(-1)[0] ?? toolName;
    if (MCP_PAYMENT.test(verb)) return "payment";
    if (MCP_DELETE.test(verb)) return "delete";
    if (MCP_DEPLOY.test(verb)) return "deploy";
    if (MCP_MESSAGE.test(verb)) return "message";
  }
  const url = urlOf(input);
  if (url && PAYMENT_CMD.some((r) => r.test(url))) return "payment";
  return null;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** The words read out before the confirm word: what it will actually do. */
export function readBackOf(toolName: string, input: unknown): string {
  const max = MOBILE_LIMITS.readBackChars;
  const cmd = commandOf(input);
  if (cmd) return clip(`Run the command: ${cmd}`, max);
  const file = pathOf(input);
  if (/^(write|create)/i.test(toolName) && file) return clip(`Write the file ${file}`, max);
  if (/edit/i.test(toolName) && file) return clip(`Edit the file ${file}`, max);
  if (file) return clip(`${toolName} on ${file}`, max);
  const url = urlOf(input);
  if (url) return clip(`Open ${url}`, max);
  if (toolName.startsWith("mcp__")) {
    const [, server, tool] = toolName.split("__");
    return clip(`Use ${tool ?? toolName} from ${server ?? "a connector"}`, max);
  }
  return clip(`Use ${toolName}`, max);
}

export function detailOf(input: unknown): string {
  let text: string;
  try {
    text = typeof input === "string" ? input : JSON.stringify(input, null, 2);
  } catch {
    text = String(input);
  }
  text = text ?? "";
  return text.length <= MOBILE_LIMITS.detailChars ? text : `${text.slice(0, MOBILE_LIMITS.detailChars - 1)}…`;
}

export function approvalAsk(terminalId: string, requestId: string, toolName: string, input: unknown, at: string): MobileApprovalAsk {
  const risk = riskOf(toolName, input);
  return {
    kind: "approval",
    terminalId,
    requestId,
    at,
    toolName,
    readBack: readBackOf(toolName, input),
    detail: detailOf(input),
    risk,
    allowVia: risk ? ["face_id"] : ["voice", "tap"],
  };
}

const NEGATIONS = new Set(["no", "not", "dont", "don't", "do not", "cancel", "stop", "deny", "wait", "never", "nope", "hold"]);

/**
 * Whether a speech transcript allows: it holds the confirm word, and nothing
 * that takes it back. "Confirm" yes; "don't confirm", "no, confirm later",
 * "wait" no. Strict on purpose: a missed allow costs a repeat, a wrong one
 * runs a command.
 */
export function transcriptConfirms(transcript: string): boolean {
  if (transcript.length > MOBILE_LIMITS.maxTranscriptChars) return false;
  const words = transcript
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[^a-z' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (!words.includes(VOICE_CONFIRM_WORD)) return false;
  for (let i = 0; i < words.length; i++) {
    if (NEGATIONS.has(words[i])) return false;
    if (words[i] === "do" && words[i + 1] === "not") return false;
  }
  return true;
}

export type ApprovalVerdict =
  | { ok: true; decision: "allow_once" | "deny" }
  | {
      ok: false;
      refusal:
        | "always_allow_not_from_phone"
        | "voice_token_missing"
        | "voice_confirm_word_missing"
        | "risky_needs_face_id"
        | "malformed";
    };

/**
 * The first pass on an answer from the phone. The token's freshness and the
 * Face ID signature are checked by the bridge, which holds the tokens and the
 * keys; this says which of them the answer needs.
 */
export function judgeApproval(
  ask: Pick<MobileApprovalAsk, "risk">,
  answer: { decision: unknown; via: Via; voiceToken?: string; transcript?: string; faceIdSignature?: string },
): ApprovalVerdict {
  if (answer.decision === "allow_always") return { ok: false, refusal: "always_allow_not_from_phone" };
  if (answer.decision === "deny") return { ok: true, decision: "deny" };
  if (answer.decision !== "allow_once") return { ok: false, refusal: "malformed" };
  if (ask.risk) {
    if (answer.via === "voice" || !answer.faceIdSignature) return { ok: false, refusal: "risky_needs_face_id" };
    return { ok: true, decision: "allow_once" };
  }
  if (answer.via === "voice") {
    if (!answer.voiceToken) return { ok: false, refusal: "voice_token_missing" };
    if (typeof answer.transcript !== "string" || !transcriptConfirms(answer.transcript)) {
      return { ok: false, refusal: "voice_confirm_word_missing" };
    }
  }
  return { ok: true, decision: "allow_once" };
}
