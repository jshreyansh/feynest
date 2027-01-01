/** A commit or push stopped because it holds a secret: what the card shows. Never the secret itself. */
import type { SecretRule } from "./secret-scan";

export type SecretOperation = "commit" | "push";

export interface SecretPlace {
  path: string;
  line: number;
  rule: SecretRule;
  /** The line, with every secret on it hidden. */
  masked: string;
}

export interface SecretAsk {
  id: string;
  at: number;
  terminalId: string;
  operation: SecretOperation;
  /** The repository's folder. */
  repo: string;
  places: SecretPlace[];
  /** Found beyond the ones listed. */
  more: number;
}
