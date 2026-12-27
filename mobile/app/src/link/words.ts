import type { MobileRefusal, RiskKind } from "../../../../shared/mobile-protocol";

export const RISK_LABEL: Record<RiskKind, string> = {
  delete: "Deletes files or data",
  push_main: "Pushes to main or merges",
  deploy: "Deploys or publishes",
  payment: "Moves money",
  message: "Messages other people",
  secret: "Reads or writes a secret",
};

/** What a refusal from the Mac means, in words for the person. */
export function refusalWords(code: MobileRefusal | string | undefined, detail?: string): string {
  switch (code) {
    case "always_allow_not_from_phone":
      return "Always-allow is set on your Mac only.";
    case "secret_answer_on_mac":
      return "This one asks for a secret, so answer it on your Mac.";
    case "risky_needs_face_id": {
      const label = detail && detail in RISK_LABEL ? RISK_LABEL[detail as RiskKind].toLowerCase() : null;
      return `This needs a tap and Face ID${label ? `: ${label}` : ""}.`;
    }
    case "face_id_signature_bad":
      return "Face ID didn't check out. Nothing was allowed.";
    case "voice_confirm_word_missing":
      return 'I didn\'t hear "confirm", so nothing was allowed.';
    case "voice_token_missing":
    case "voice_token_stale":
      return "That took too long. Ask me to read it again.";
    case "ask_gone":
      return "It was already answered.";
    case "not_running":
      return "That manager isn't running on your Mac.";
    case "not_a_chat":
      return "That manager runs in a terminal, so it can be read on the Mac only.";
    case "unknown_manager":
      return "That agent isn't on your Mac any more.";
    case "unknown_workdesk":
      return "That workdesk isn't on your Mac any more.";
    case "unknown_folder":
      return "That folder isn't registered on this workdesk.";
    case "unknown_task":
      return "That task isn't on your Mac any more.";
    case "unknown_artifact":
      return "That artifact isn't on your Mac any more.";
    case "unknown_schedule":
      return "That schedule isn't on your Mac any more.";
    case "unknown_link":
      return "That workdesk link isn't there any more.";
    case "unknown_pull_intent":
      return "That pull request isn't on your Mac any more.";
    case "pull_request_used":
      return "That signed pull request was already used.";
    case "pull_request_expired":
      return "That pull request expired before your Mac could run it.";
    case "not_granted":
      return "Your Mac doesn't let this iPhone do that.";
    case "introduction_used":
      return "That connection was already used. Try again.";
    case "introduction_expired":
      return "That took too long, or the clocks don't match. Try again.";
    case "unknown_peer":
      return "Those two aren't connected any more.";
    case "unsupported":
      return "Update Feynest on your Mac to use this feature.";
    case "too_old":
      return "Your Mac was asleep too long for that request. Try again now that it's awake.";
    case "too_long":
      return "That message is too long.";
    case "malformed":
      return "Your Mac couldn't read that message.";
    default: {
      const clean = detail?.trim();
      return clean ? clean.slice(0, 200) : "Your Mac couldn't do that.";
    }
  }
}

export function pairingWords(reason: string | undefined): string {
  switch (reason) {
    case "expired":
      return "That code has expired. Make a new one on your Mac.";
    case "bad_code":
      return "That code doesn't match the one on your Mac. Make a new one and scan again.";
    case "too_many_tries":
      return "Too many wrong codes. Make a new one on your Mac.";
    default:
      return "Your Mac couldn't pair with this phone.";
  }
}
