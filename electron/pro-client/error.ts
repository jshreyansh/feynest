import type { ProError, ProErrorCode } from "../../shared/pro-account";

export class ProClientError extends Error {
  constructor(
    readonly code: ProErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProClientError";
  }
}

/** What the window is told. Anything unexpected stays in the log: it can hold addresses or provider text. */
export function toProError(error: unknown): ProError {
  if (error instanceof ProClientError) return { code: error.code, message: error.message };
  console.error("[pro] unexpected:", error instanceof Error ? error.message : typeof error);
  return { code: "bad_reply", message: "Something went wrong. Try again." };
}
