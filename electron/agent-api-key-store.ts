/**
 * Main-process encrypted storage for the legacy Agent Bubble API key.
 *
 * Replaces the old broad `secure:encrypt` / `secure:decrypt` IPC oracle:
 * the renderer never receives a decrypted secret back over IPC. It sees only
 * whether a key is stored plus a short masked hint, while `agent:send` reads
 * the plaintext directly inside the main process.
 *
 * One-time migration (`migrateLegacy`) is guarded by a permanent `migrated`
 * flag that survives `clear()` so a compromised renderer can never wipe the
 * key and abuse `migrateLegacy` to decrypt arbitrary `safeStorage` blobs.
 */

import fs from "node:fs";
import path from "node:path";

export interface AgentApiKeyCrypto {
  isAvailable(): boolean;
  encrypt(plaintext: string): Buffer;
  decrypt(ciphertext: Buffer): string;
}

export interface AgentApiKeyStatus {
  available: boolean;
  hasKey: boolean;
  maskedHint: string | null;
}

interface StoredAgentApiKeyFile {
  version: 1;
  ciphertext: string | null;
  maskedHint: string | null;
  migrated: boolean;
  updatedAt: number;
}

const PLAINTEXT_FALLBACK_PREFIX = "plain:";
const MAX_API_KEY_LENGTH = 8_192;

/** Builds a short non-sensitive hint (never exposes the secret itself). */
export function maskAgentApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export class AgentApiKeyStore {
  private readonly filePath: string;
  private readonly crypto: AgentApiKeyCrypto;

  constructor(options: { filePath: string; crypto: AgentApiKeyCrypto }) {
    this.filePath = options.filePath;
    this.crypto = options.crypto;
  }

  status(): AgentApiKeyStatus {
    const available = this.crypto.isAvailable();
    const record = this.readRecord();
    if (!record || !record.ciphertext) {
      return { available, hasKey: false, maskedHint: null };
    }
    return {
      available,
      hasKey: true,
      maskedHint: record.maskedHint || "••••",
    };
  }

  set(apiKey: string): AgentApiKeyStatus {
    if (typeof apiKey !== "string") {
      throw new Error("API key must be a string");
    }
    const trimmed = apiKey.trim();
    if (trimmed.length > MAX_API_KEY_LENGTH) {
      throw new Error("API key is too long");
    }
    if (!trimmed) {
      this.clear();
      return this.status();
    }
    if (!this.crypto.isAvailable()) {
      throw new Error(
        "OS secure storage (safeStorage) is unavailable; refusing to store an unencrypted API key.",
      );
    }
    const ciphertext = this.crypto.encrypt(trimmed).toString("base64");
    const payload: StoredAgentApiKeyFile = {
      version: 1,
      ciphertext,
      maskedHint: maskAgentApiKey(trimmed),
      // Once a key has been set directly via the scoped API, legacy migration
      // is permanently closed.
      migrated: true,
      updatedAt: Date.now(),
    };
    this.writeRecord(payload);
    return {
      available: true,
      hasKey: true,
      maskedHint: payload.maskedHint,
    };
  }

  clear(): void {
    const existing = this.readRecord();
    if (existing?.migrated) {
      // Keep the permanent migrated tombstone on disk (with no ciphertext) so
      // `migrateLegacy` cannot be re-armed after clearing the key.
      this.writeRecord({
        version: 1,
        ciphertext: null,
        maskedHint: null,
        migrated: true,
        updatedAt: Date.now(),
      });
      return;
    }
    try {
      fs.unlinkSync(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  /**
   * Main-process-only accessor used when sending an Agent Bubble request.
   * Never expose this value over IPC or to the renderer.
   */
  getPlaintextForMain(): string | null {
    if (!this.crypto.isAvailable()) return null;
    const record = this.readRecord();
    if (!record || !record.ciphertext) return null;
    try {
      const value = this.crypto.decrypt(Buffer.from(record.ciphertext, "base64")).trim();
      return value || null;
    } catch {
      return null;
    }
  }

  /**
   * Permanently one-time migration from the renderer's legacy
   * `feynest-secure-apikey` localStorage blob (`plain:<key>` or a base64
   * safeStorage payload). Decrypts inside main only, saves to the owner-only
   * file, and never returns plaintext back to the caller.
   */
  migrateLegacy(rawValue: string): AgentApiKeyStatus {
    if (typeof rawValue !== "string") {
      throw new Error("Legacy API key value must be a string");
    }
    if (rawValue.length > MAX_API_KEY_LENGTH * 2) {
      throw new Error("Legacy API key value is too long");
    }
    const existing = this.readRecord();
    if (existing?.migrated || existing?.ciphertext) {
      return this.status();
    }

    const trimmed = rawValue.trim();
    if (!trimmed) {
      this.markMigratedWithoutKey();
      return this.status();
    }

    if (!this.crypto.isAvailable()) {
      throw new Error(
        "OS secure storage (safeStorage) is unavailable; refusing to migrate API key.",
      );
    }

    let plaintext: string;
    if (trimmed.startsWith(PLAINTEXT_FALLBACK_PREFIX)) {
      plaintext = trimmed.slice(PLAINTEXT_FALLBACK_PREFIX.length).trim();
    } else {
      // Non-`plain:` values must decrypt cleanly; never store raw ciphertext
      // as a plaintext API key.
      plaintext = this.crypto.decrypt(Buffer.from(trimmed, "base64")).trim();
    }

    if (!plaintext) {
      this.markMigratedWithoutKey();
      return this.status();
    }
    return this.set(plaintext);
  }

  /** Marks legacy migration as permanently complete when no legacy key exists. */
  markMigratedWithoutKey(): void {
    const existing = this.readRecord();
    if (existing?.migrated || existing?.ciphertext) return;
    this.writeRecord({
      version: 1,
      ciphertext: null,
      maskedHint: null,
      migrated: true,
      updatedAt: Date.now(),
    });
  }

  private readRecord(): StoredAgentApiKeyFile | null {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredAgentApiKeyFile>;
      if (parsed && parsed.version === 1) {
        const ciphertext =
          typeof parsed.ciphertext === "string" && parsed.ciphertext.length > 0
            ? parsed.ciphertext
            : null;
        return {
          version: 1,
          ciphertext,
          maskedHint:
            ciphertext && typeof parsed.maskedHint === "string"
              ? parsed.maskedHint
              : ciphertext
                ? "••••"
                : null,
          migrated: Boolean(parsed.migrated || ciphertext),
          updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
        };
      }
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return null;
    }
  }

  private writeRecord(payload: StoredAgentApiKeyFile): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const staging = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(staging, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
      fs.chmodSync(staging, 0o600);
      fs.renameSync(staging, this.filePath);
    } catch (error) {
      try {
        fs.unlinkSync(staging);
      } catch {
        // ignore cleanup error
      }
      throw error;
    }
  }
}
