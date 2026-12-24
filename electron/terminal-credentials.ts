/**
 * Who is calling: each terminal Feynest starts gets a credential of its own,
 * derived from a secret made at launch, so a call to Feynest's local API can say
 * which terminal it comes from and be believed. The launch token (in the port
 * file) only says the caller is on this Mac; anything that acts on a terminal's
 * behalf, such as driving the browser wired to it, needs this.
 *
 * Credentials aren't stored: each is worked out again to check it. The secret
 * is made anew at each launch, unless workers may outlive the app (the worker
 * daemon). Then it's kept in an owner-only file, or a worker that survived a
 * restart could no longer prove which terminal it is.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** The environment variable a terminal's credential travels in. */
export const TERMINAL_TOKEN_ENV = "FEYNEST_TERMINAL_TOKEN";
/** The request headers the tool server sends them in. */
export const TERMINAL_ID_HEADER = "x-feynest-terminal";
export const TERMINAL_TOKEN_HEADER = "x-feynest-terminal-token";

const TERMINAL_ID = /^[A-Za-z0-9._-]{1,128}$/;

export class TerminalCredentials {
  constructor(private secret: Buffer = randomBytes(32)) {}

  /**
   * Takes the secret kept in `file`, making it the first time. Call it before
   * any terminal starts: credentials given out earlier stop working.
   */
  usePersistedSecret(file: string): void {
    this.secret = loadOrCreateSecret(file);
  }

  tokenFor(terminalId: string): string {
    return createHmac("sha256", this.secret).update(`terminal:${terminalId}`).digest("base64url");
  }

  /** The terminal a request comes from, if it proved it; null otherwise. */
  verify(terminalId: unknown, token: unknown): string | null {
    if (typeof terminalId !== "string" || typeof token !== "string" || !TERMINAL_ID.test(terminalId)) return null;
    const expected = Buffer.from(this.tokenFor(terminalId));
    const supplied = Buffer.from(token);
    return expected.length === supplied.length && timingSafeEqual(expected, supplied) ? terminalId : null;
  }
}

const SECRET_BYTES = 32;

function readSecret(file: string): Buffer | null {
  let fd: number;
  try {
    // Never through a link: it could name a file someone else can read or write.
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = fs.fstatSync(fd);
    const ours = process.getuid === undefined || stat.uid === process.getuid();
    // One that others could read isn't a secret any more.
    const ownerOnly = process.platform === "win32" || (stat.mode & 0o077) === 0;
    if (!stat.isFile() || !ours || !ownerOnly) return null;
    const secret = Buffer.from(fs.readFileSync(fd, "utf8").trim(), "hex");
    return secret.length === SECRET_BYTES ? secret : null;
  } finally {
    fs.closeSync(fd);
  }
}

export function loadOrCreateSecret(file: string): Buffer {
  const kept = readSecret(file);
  if (kept) return kept;
  const secret = randomBytes(SECRET_BYTES);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, secret.toString("hex"), { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
  return secret;
}

/** This launch's. */
export const terminalCredentials = new TerminalCredentials();
