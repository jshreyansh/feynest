/**
 * Main-process Keychain-encrypted logins store (`FeynestLoginStore`) and
 * short-lived in-memory offer manager (`PendingSaveOfferStore`).
 *
 * Persisted to `${FEYNEST_DIR}/browser-logins.enc` with `0o600` permissions.
 * Every password is encrypted with Electron `safeStorage` (backed by macOS
 * Keychain). If secure storage is unavailable, saving is refused.
 *
 * Plaintext passwords never leave main except through an explicit Touch ID
 * gated reveal call in Settings, and never reach agents, transcripts, logs,
 * action records, memory, or error messages.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomically } from "./agent-launch";
import type { SecretCipher } from "./harness-profiles";
import {
  effectiveLoginPolicy,
  extractExactOriginSite,
  normalizeLoginSiteInput,
  type AgentLoginCandidate,
  type BrowserLoginSummary,
  type CredentialSource,
  type LoginAskPolicy,
  type LoginSourceKind,
  type PendingSaveLoginOffer,
  type SaveBrowserLoginInput,
} from "../shared/browser-logins";

const STORE_FILENAME = "browser-logins.enc";
const MAX_USERNAME_LEN = 256;
const MAX_LABEL_LEN = 120;
const MAX_PASSWORD_LEN = 4096;
const OFFER_TTL_MS = 2 * 60_000;
const MAX_PENDING_OFFERS = 20;

interface StoredLoginRecord {
  id: string;
  identityId: string;
  site: string;
  username: string;
  encryptedPassword: string;
  label?: string;
  workdeskIds?: string[];
  askPolicy: LoginAskPolicy;
  source: LoginSourceKind;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

interface StoredLoginsFile {
  version: 1;
  logins: StoredLoginRecord[];
  /** Sites per browser profile where the user clicked "Never for this site". */
  neverSaveSites: Record<string, string[]>;
}

const VALID_POLICIES: ReadonlySet<string> = new Set(["ask", "always_touch_id"]);
const VALID_SOURCES: ReadonlySet<string> = new Set(["feynest", "chrome_import"]);

function toSummary(rec: StoredLoginRecord): BrowserLoginSummary {
  const { effectivePolicy, moneySite } = effectiveLoginPolicy(rec.site, rec.askPolicy);
  return {
    id: rec.id,
    identityId: rec.identityId,
    site: rec.site,
    username: rec.username,
    ...(rec.label ? { label: rec.label } : {}),
    ...(rec.workdeskIds && rec.workdeskIds.length > 0 ? { workdeskIds: [...rec.workdeskIds] } : {}),
    askPolicy: rec.askPolicy,
    effectivePolicy,
    moneySite,
    source: rec.source,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    ...(typeof rec.lastUsedAt === "number" ? { lastUsedAt: rec.lastUsedAt } : {}),
  };
}

function sanitizeWorkdeskIds(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned = [...new Set(raw.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean))];
  return cleaned.length > 0 ? cleaned : undefined;
}

export class FeynestLoginStore implements CredentialSource {
  readonly sourceId = "feynest";
  private readonly filePath: string;
  private readonly cipher: SecretCipher;
  private readonly now: () => number;
  private loaded = false;
  private state: StoredLoginsFile = { version: 1, logins: [], neverSaveSites: {} };

  constructor(opts: { baseDir: string; cipher: SecretCipher; now?: () => number }) {
    this.filePath = path.join(opts.baseDir, STORE_FILENAME);
    this.cipher = opts.cipher;
    this.now = opts.now ?? (() => Date.now());
  }

  isAvailable(): boolean {
    try {
      return this.cipher.isAvailable();
    } catch {
      return false;
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredLoginsFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.logins)) return;
      const logins: StoredLoginRecord[] = [];
      for (const item of parsed.logins) {
        if (!item || typeof item !== "object") continue;
        if (
          typeof item.id !== "string" || !item.id ||
          typeof item.identityId !== "string" || !item.identityId ||
          typeof item.site !== "string" || !item.site ||
          typeof item.username !== "string" || !item.username ||
          typeof item.encryptedPassword !== "string" || !item.encryptedPassword
        ) {
          continue;
        }
        const normalizedSite = normalizeLoginSiteInput(item.site);
        if (!normalizedSite) continue;
        logins.push({
          id: item.id,
          identityId: item.identityId,
          site: normalizedSite,
          username: item.username,
          encryptedPassword: item.encryptedPassword,
          ...(typeof item.label === "string" && item.label.trim() ? { label: item.label.trim().slice(0, MAX_LABEL_LEN) } : {}),
          ...(sanitizeWorkdeskIds(item.workdeskIds) ? { workdeskIds: sanitizeWorkdeskIds(item.workdeskIds) } : {}),
          askPolicy: VALID_POLICIES.has(item.askPolicy) ? item.askPolicy : "ask",
          source: VALID_SOURCES.has(item.source) ? item.source : "feynest",
          createdAt: typeof item.createdAt === "number" ? item.createdAt : 0,
          updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : 0,
          ...(typeof item.lastUsedAt === "number" ? { lastUsedAt: item.lastUsedAt } : {}),
        });
      }
      const neverSaveSites: Record<string, string[]> = {};
      if (parsed.neverSaveSites && typeof parsed.neverSaveSites === "object") {
        for (const [identityId, sites] of Object.entries(parsed.neverSaveSites)) {
          if (!Array.isArray(sites)) continue;
          const valid = [...new Set(sites.map((s) => (typeof s === "string" ? normalizeLoginSiteInput(s) : null)).filter((s): s is string => !!s))];
          if (valid.length > 0) neverSaveSites[identityId] = valid;
        }
      }
      this.state = { version: 1, logins, neverSaveSites };
    } catch {
      this.state = { version: 1, logins: [], neverSaveSites: {} };
    }
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileAtomically(this.filePath, `${JSON.stringify(this.state, null, 2)}\n`);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // Best effort on non-POSIX filesystems.
    }
  }

  list(filter?: { identityId?: string; site?: string; workdeskId?: string }): BrowserLoginSummary[] {
    this.ensureLoaded();
    const wantedSite = filter?.site ? normalizeLoginSiteInput(filter.site) : null;
    return this.state.logins
      .filter((rec) => {
        if (filter?.identityId && rec.identityId !== filter.identityId) return false;
        if (wantedSite && rec.site !== wantedSite) return false;
        if (filter?.workdeskId && rec.workdeskIds && rec.workdeskIds.length > 0 && !rec.workdeskIds.includes(filter.workdeskId)) {
          return false;
        }
        return true;
      })
      .map(toSummary)
      .sort((a, b) => a.site.localeCompare(b.site) || a.username.localeCompare(b.username));
  }

  /**
   * Lists candidate logins for an agent on a specific page URL.
   * Enforces exact HTTPS/localhost origin match, profile match, and workdesk scope.
   */
  listForAgent(input: { identityId: string; pageUrl: string; workdeskId?: string }): { site: string | null; logins: AgentLoginCandidate[] } {
    const origin = extractExactOriginSite(input.pageUrl);
    if (!origin) return { site: null, logins: [] };
    const matches = this.list({
      identityId: input.identityId,
      site: origin.site,
      ...(input.workdeskId ? { workdeskId: input.workdeskId } : {}),
    });
    return {
      site: origin.site,
      logins: matches.map((m) => ({
        id: m.id,
        site: m.site,
        username: m.username,
        ...(m.label ? { label: m.label } : {}),
      })),
    };
  }

  getSummary(id: string): BrowserLoginSummary | null {
    this.ensureLoaded();
    const rec = this.state.logins.find((l) => l.id === id);
    return rec ? toSummary(rec) : null;
  }

  /** Main-process only. Decrypts the saved password for filling or Touch ID reveal. */
  getSecret(id: string): { summary: BrowserLoginSummary; password: string } | null {
    this.ensureLoaded();
    const rec = this.state.logins.find((l) => l.id === id);
    if (!rec) return null;
    if (!this.isAvailable()) {
      throw new Error("Secure storage is unavailable on this Mac, so saved passwords cannot be read right now.");
    }
    const password = this.cipher.decrypt(rec.encryptedPassword);
    return { summary: toSummary(rec), password };
  }

  /**
   * Reveals a password only after explicit user authentication (Touch ID on Mac).
   */
  async revealSecret(id: string, authorize: (reason: string) => Promise<boolean>): Promise<string> {
    const summary = this.getSummary(id);
    if (!summary) throw new Error("Saved login not found.");
    const ok = await authorize(`reveal the saved password for ${summary.site}`);
    if (!ok) throw new Error("Authentication was cancelled.");
    const secret = this.getSecret(id);
    if (!secret) throw new Error("Saved login not found.");
    return secret.password;
  }

  /**
   * Checks whether the exact same `(identityId, site, username, password)` is
   * already stored, so Feynest does not offer to save a login the person
   * already saved.
   */
  hasMatchingCredential(identityId: string, site: string, username: string, password: string): boolean {
    this.ensureLoaded();
    const normalizedSite = normalizeLoginSiteInput(site);
    if (!normalizedSite) return false;
    const match = this.state.logins.find(
      (l) => l.identityId === identityId && l.site === normalizedSite && l.username === username,
    );
    if (!match || !this.isAvailable()) return false;
    try {
      return this.cipher.decrypt(match.encryptedPassword) === password;
    } catch {
      return false;
    }
  }

  save(input: SaveBrowserLoginInput): BrowserLoginSummary {
    this.ensureLoaded();
    if (!this.isAvailable()) {
      throw new Error("Secure storage is unavailable on this Mac; Feynest will not save passwords unencrypted.");
    }
    const identityId = typeof input.identityId === "string" ? input.identityId.trim() : "";
    if (!identityId) throw new Error("A browser profile is required.");
    const site = normalizeLoginSiteInput(input.site);
    if (!site) throw new Error("Enter a valid HTTPS site host (or localhost).");
    const username = typeof input.username === "string" ? input.username.trim().slice(0, MAX_USERNAME_LEN) : "";
    if (!username) throw new Error("Username or email is required.");
    const label = typeof input.label === "string" && input.label.trim() ? input.label.trim().slice(0, MAX_LABEL_LEN) : undefined;
    const workdeskIds = sanitizeWorkdeskIds(input.workdeskIds);
    const askPolicy: LoginAskPolicy = input.askPolicy && VALID_POLICIES.has(input.askPolicy) ? input.askPolicy : "ask";
    const source: LoginSourceKind = input.source && VALID_SOURCES.has(input.source) ? input.source : "feynest";
    const ts = this.now();

    const existingById = input.id ? this.state.logins.find((l) => l.id === input.id) : undefined;
    const existingByKey = !existingById
      ? this.state.logins.find((l) => l.identityId === identityId && l.site === site && l.username === username)
      : undefined;
    const existing = existingById ?? existingByKey;

    let encryptedPassword: string;
    if (typeof input.password === "string" && input.password.length > 0) {
      if (input.password.length > MAX_PASSWORD_LEN) throw new Error("Password is too long.");
      encryptedPassword = this.cipher.encrypt(input.password);
    } else if (existing) {
      encryptedPassword = existing.encryptedPassword;
    } else {
      throw new Error("Password is required.");
    }

    if (existing) {
      // Prevent editing one login into a duplicate of a different saved login.
      const collision = this.state.logins.find(
        (l) => l.id !== existing.id && l.identityId === identityId && l.site === site && l.username === username,
      );
      if (collision) {
        throw new Error(`A saved login for ${site} (${username}) already exists in this profile.`);
      }
      existing.identityId = identityId;
      existing.site = site;
      existing.username = username;
      existing.encryptedPassword = encryptedPassword;
      if (label !== undefined) existing.label = label;
      else delete existing.label;
      if (workdeskIds !== undefined) existing.workdeskIds = workdeskIds;
      else delete existing.workdeskIds;
      existing.askPolicy = askPolicy;
      if (input.source) existing.source = source;
      existing.updatedAt = ts;
      this.removeNeverSave(identityId, site);
      this.persist();
      return toSummary(existing);
    }

    const record: StoredLoginRecord = {
      id: `login-${randomUUID()}`,
      identityId,
      site,
      username,
      encryptedPassword,
      ...(label ? { label } : {}),
      ...(workdeskIds ? { workdeskIds } : {}),
      askPolicy,
      source,
      createdAt: ts,
      updatedAt: ts,
    };
    this.state.logins.push(record);
    this.removeNeverSave(identityId, site);
    this.persist();
    return toSummary(record);
  }

  delete(id: string): boolean {
    this.ensureLoaded();
    const before = this.state.logins.length;
    this.state.logins = this.state.logins.filter((l) => l.id !== id);
    if (this.state.logins.length === before) return false;
    this.persist();
    return true;
  }

  clearIdentity(identityId: string): number {
    this.ensureLoaded();
    const before = this.state.logins.length;
    this.state.logins = this.state.logins.filter((l) => l.identityId !== identityId);
    const hadNever = Boolean(this.state.neverSaveSites[identityId]?.length);
    delete this.state.neverSaveSites[identityId];
    const removed = before - this.state.logins.length;
    if (removed > 0 || hadNever) this.persist();
    return removed;
  }

  recordUse(id: string): void {
    this.ensureLoaded();
    const rec = this.state.logins.find((l) => l.id === id);
    if (!rec) return;
    rec.lastUsedAt = this.now();
    this.persist();
  }

  isNeverSave(identityId: string, site: string): boolean {
    this.ensureLoaded();
    const normalized = normalizeLoginSiteInput(site);
    if (!normalized) return false;
    return (this.state.neverSaveSites[identityId] ?? []).includes(normalized);
  }

  addNeverSave(identityId: string, site: string): void {
    this.ensureLoaded();
    const normalized = normalizeLoginSiteInput(site);
    if (!normalized) return;
    const list = new Set(this.state.neverSaveSites[identityId] ?? []);
    if (list.has(normalized)) return;
    list.add(normalized);
    this.state.neverSaveSites[identityId] = [...list].sort();
    this.persist();
  }

  removeNeverSave(identityId: string, site: string): void {
    this.ensureLoaded();
    const normalized = normalizeLoginSiteInput(site);
    if (!normalized) return;
    const existing = this.state.neverSaveSites[identityId];
    if (!existing) return;
    const next = existing.filter((s) => s !== normalized);
    if (next.length === existing.length) return;
    if (next.length > 0) this.state.neverSaveSites[identityId] = next;
    else delete this.state.neverSaveSites[identityId];
    this.persist();
  }

  listNeverSave(identityId: string): string[] {
    this.ensureLoaded();
    return [...(this.state.neverSaveSites[identityId] ?? [])];
  }
}

interface PendingOfferEntry extends PendingSaveLoginOffer {
  password: string;
}

/**
 * In-memory, short-lived buffer of login credentials submitted manually by the
 * person in a Feynest browser tile, waiting for "Save / Not now / Never".
 * Passwords never touch disk or the renderer until the person clicks Save.
 */
export class PendingSaveOfferStore {
  private readonly entries = new Map<string, PendingOfferEntry>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  private prune(): void {
    const cutoff = this.now() - OFFER_TTL_MS;
    for (const [id, entry] of this.entries) {
      if (entry.at < cutoff) this.entries.delete(id);
    }
  }

  offer(input: { cardId: string; webContentsId?: number; identityId: string; site: string; username: string; password: string }): PendingSaveLoginOffer {
    this.prune();
    // Replace any existing offer for the same card/page so only the latest submission shows.
    for (const [id, entry] of this.entries) {
      if ((input.cardId && entry.cardId === input.cardId) || (input.webContentsId !== undefined && entry.webContentsId === input.webContentsId)) {
        this.entries.delete(id);
      }
    }
    if (this.entries.size >= MAX_PENDING_OFFERS) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey) this.entries.delete(oldestKey);
    }
    const offerId = `save-offer-${randomUUID()}`;
    const entry: PendingOfferEntry = {
      offerId,
      cardId: input.cardId,
      ...(input.webContentsId !== undefined ? { webContentsId: input.webContentsId } : {}),
      identityId: input.identityId,
      site: input.site,
      username: input.username,
      password: input.password,
      at: this.now(),
    };
    this.entries.set(offerId, entry);
    return this.toPublic(entry);
  }

  private toPublic(entry: PendingOfferEntry): PendingSaveLoginOffer {
    return {
      offerId: entry.offerId,
      cardId: entry.cardId,
      ...(entry.webContentsId !== undefined ? { webContentsId: entry.webContentsId } : {}),
      identityId: entry.identityId,
      site: entry.site,
      username: entry.username,
      at: entry.at,
    };
  }

  take(offerId: string): PendingOfferEntry | null {
    this.prune();
    const entry = this.entries.get(offerId);
    if (!entry) return null;
    this.entries.delete(offerId);
    return entry;
  }

  dismiss(offerId: string): boolean {
    this.prune();
    return this.entries.delete(offerId);
  }

  clearForCard(cardId: string): void {
    for (const [id, entry] of this.entries) {
      if (entry.cardId === cardId) this.entries.delete(id);
    }
  }

  clearForPage(webContentsId: number): void {
    for (const [id, entry] of this.entries) {
      if (entry.webContentsId === webContentsId) this.entries.delete(id);
    }
  }
}

/**
 * Prompts macOS Touch ID (or system biometric/watch/password sheet) via
 * Electron `systemPreferences.promptTouchID`. Returns false on cancel/error.
 */
export async function promptMacTouchId(
  reason: string,
  prefs?: { canPromptTouchID?: () => boolean; promptTouchID?: (reason: string) => Promise<void> },
): Promise<{ ok: boolean; available: boolean }> {
  const can = typeof prefs?.canPromptTouchID === "function" ? prefs.canPromptTouchID() : false;
  if (!can || typeof prefs?.promptTouchID !== "function") {
    return { ok: false, available: false };
  }
  try {
    await prefs.promptTouchID(reason);
    return { ok: true, available: true };
  } catch {
    return { ok: false, available: true };
  }
}
