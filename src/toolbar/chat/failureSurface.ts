import { classifyFailure, type ChatFailure } from "../../../shared/chat-failure";
import type { ChatTranscript } from "../../../shared/chat-transcript";

/**
 * Which one card under a chat's thread speaks for what went wrong (T-132).
 * A failure used to be said up to three times: the failure card, the limit
 * card, and the failed turn's own note. Pure, so the choice is tested
 * without React.
 */

/** The failure the card shows: the chat's, or one read from a process failure that came without a kind. */
export function shownFailure(transcript: Pick<ChatTranscript, "problem" | "failure">): ChatFailure | null {
  if (transcript.problem) return transcript.problem;
  return transcript.failure ? { ...classifyFailure(transcript.failure), exited: true } : null;
}

export type FailureSurface = "failure" | "limit";

/** About the usage limit. Claude's "You've hit your limit" names no quota, so it is classed as a crash. */
const isLimitFailure = (failure: ChatFailure) => failure.kind === "out_of_quota" || /\b(hit|reached) your (\w+ )?limit\b/i.test(failure.raw ?? "");

/**
 * The limit card when the account is out of usage and nothing else is wrong;
 * the failure card for any other failure, even while out of usage; null when
 * neither is due.
 */
export function failureSurface(transcript: Pick<ChatTranscript, "running" | "problem" | "failure" | "limit">): FailureSurface | null {
  if (transcript.running) return null;
  const failure = shownFailure(transcript);
  if (transcript.limit?.status === "limited" && (!failure || isLimitFailure(failure))) return "limit";
  return failure ? "failure" : null;
}

/**
 * The failed turn whose note would only repeat the card: the last one, when
 * it failed the way the card says. Earlier turns keep their notes, and so
 * does a last turn that failed some other way.
 */
export function repeatedFailureNote(transcript: Pick<ChatTranscript, "running" | "problem" | "failure" | "limit" | "messages">): string | null {
  const surface = failureSurface(transcript);
  if (!surface) return null;
  const last = [...transcript.messages].reverse().find((m) => m.role !== "note");
  if (last?.role !== "assistant" || last.outcome !== "error") return null;
  const failed = last.failure ?? classifyFailure(last.error);
  if (surface === "limit") return isLimitFailure(failed) ? last.id : null;
  const shown = shownFailure(transcript);
  return shown?.kind === failed.kind && !!shown.exited === !!failed.exited ? last.id : null;
}
