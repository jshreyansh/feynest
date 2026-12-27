/**
 * The signed-in session on disk (pro-account.json, owner-only). The token is
 * sealed by the OS keychain; without one Feynest won't keep it. A deletion's
 * receipt is kept too: it's all that's left once the account is gone.
 */

import fs from "node:fs";
import path from "node:path";
import type { AccountSessionV1, ProDeletionReceipt } from "../../shared/pro-account";
import { isRecord } from "./cloud-api";
import { ProClientError } from "./error";

export interface SecretBox {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}
export interface StoredSession {
  token: string;
  session: AccountSessionV1;
  /** When this token was given out. */
  issuedAt: number;
}
interface OnDisk {
  version: 1;
  /** A token is only ever sent back to the cloud that gave it. */
  apiUrl: string;
  sealed: string | null;
  deletion: ProDeletionReceipt | null;
}

export class ProSessionStore {
  private readonly file: string;
  private current: StoredSession | null = null;
  private receipt: ProDeletionReceipt | null = null;

  constructor(
    dir: string,
    private readonly apiUrl: string,
    private readonly secrets: SecretBox,
  ) {
    this.file = path.join(dir, "pro-account.json");
    this.load();
  }

  get session(): StoredSession | null {
    return this.current;
  }
  get deletion(): ProDeletionReceipt | null {
    return this.receipt;
  }

  assertCanStore(): void {
    if (!this.secrets.available()) throw new ProClientError("secure_storage", "This Mac's keychain isn't available, so Feynest can't keep a sign-in safely.");
  }

  setSession(session: StoredSession | null): void {
    if (session) this.assertCanStore();
    this.current = session;
    this.save();
  }
  setDeletion(receipt: ProDeletionReceipt | null): void {
    this.receipt = receipt;
    this.save();
  }
  /** The account is being deleted: its session goes and the receipt stays, in one write. */
  deleted(receipt: ProDeletionReceipt): void {
    this.current = null;
    this.receipt = receipt;
    this.save();
  }

  private load(): void {
    let disk: unknown;
    try {
      disk = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return;
    }
    if (!isRecord(disk) || disk.version !== 1 || disk.apiUrl !== this.apiUrl) return;
    const deletion = disk.deletion;
    if (isRecord(deletion) && typeof deletion.receiptId === "string") this.receipt = deletion as unknown as ProDeletionReceipt;
    if (typeof disk.sealed !== "string") return;
    try {
      const held: unknown = JSON.parse(this.secrets.decrypt(Buffer.from(disk.sealed, "base64")));
      if (isRecord(held) && typeof held.token === "string" && isRecord(held.session)) this.current = held as unknown as StoredSession;
    } catch {
      // Sealed by another keychain: signed out here, and the cloud lets it expire.
    }
  }

  private save(): void {
    const disk: OnDisk = {
      version: 1,
      apiUrl: this.apiUrl,
      sealed: this.current ? this.secrets.encrypt(JSON.stringify(this.current)).toString("base64") : null,
      deletion: this.receipt,
    };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
