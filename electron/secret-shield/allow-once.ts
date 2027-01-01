/**
 * Commits and pushes stopped for a secret, and the ones the person let through
 * once. Kept in memory only: a restart asks again, and nothing about a secret
 * is ever written down.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { hideSecrets, type SecretRule } from "../../shared/secret-scan";
import type { SecretAsk, SecretOperation, SecretPlace } from "../../shared/secret-ask";

const ALLOWED_FOR_MS = 10 * 60_000;
/** Beyond this nobody can look at what they're letting through. */
export const MAX_ITEMS = 1000;
const SHOWN = 5;
const MAX_ASKS = 50;
const RULES = new Set<SecretRule>(["private_key", "provider_key", "token", "connection_string", "assigned_secret"]);

interface Held {
  ask: SecretAsk;
  keys: string[];
}

export class SecretShield {
  private readonly key = randomBytes(32);
  private held: Held[] = [];
  private readonly allowed = new Map<string, number>();

  constructor(
    private readonly changed: (asks: SecretAsk[]) => void,
    private readonly asked: (ask: SecretAsk) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  all(): SecretAsk[] {
    return this.held.map((h) => h.ask);
  }

  /** What the hook found, or nothing: may git go on? Throws on anything that isn't what the hook sends. */
  check(terminalId: string, body: unknown): { allowed: boolean } {
    const b = (body ?? {}) as { operation?: unknown; repo?: unknown; found?: unknown };
    const operation = b.operation === "commit" || b.operation === "push" ? (b.operation as SecretOperation) : null;
    if (!operation || typeof b.repo !== "string" || !b.repo || b.repo.length > 4096 || !Array.isArray(b.found) || b.found.length > MAX_ITEMS) throw new TypeError("That isn't a secret check");
    const repo = b.repo;
    const found = b.found.map((raw): SecretPlace & { value: string } => {
      const f = (raw ?? {}) as Record<string, unknown>;
      if (typeof f.path !== "string" || typeof f.masked !== "string" || !Number.isInteger(f.line) || !RULES.has(f.rule as SecretRule) || typeof f.value !== "string" || !/^[0-9a-f]{64}$/.test(f.value)) throw new TypeError("That isn't a secret check");
      return { path: f.path.slice(0, 500), line: f.line as number, rule: f.rule as SecretRule, masked: hideSecrets(f.path, f.masked.slice(0, 200)), value: f.value };
    });
    const same = (h: Held) => h.ask.terminalId === terminalId && h.ask.repo === repo && h.ask.operation === operation;
    const before = this.held.find(same);
    if (found.length === 0) {
      if (before) this.drop(before.ask.id);
      return { allowed: true };
    }
    const keys = found.map((f) => createHmac("sha256", this.key).update([operation, repo, f.path, f.rule, f.value].join("\0")).digest("hex"));
    const now = this.now();
    for (const [k, until] of this.allowed) if (until <= now) this.allowed.delete(k);
    if (keys.every((k) => this.allowed.has(k))) {
      for (const k of keys) this.allowed.delete(k);
      if (before) this.drop(before.ask.id);
      return { allowed: true };
    }
    // The same again joins the card that's waiting.
    if (before && before.keys.join() === keys.join()) return { allowed: false };
    const ask: SecretAsk = { id: randomUUID(), at: now, terminalId, operation, repo, places: found.slice(0, SHOWN).map(({ value: _, ...place }) => place), more: Math.max(0, found.length - SHOWN) };
    this.held = [...this.held.filter((h) => !same(h)), { ask, keys }].slice(-MAX_ASKS);
    this.changed(this.all());
    this.asked(ask);
    return { allowed: false };
  }

  /** The person's answer, from the app's window only. */
  answer(id: string, decision: "once" | "keep"): SecretAsk | null {
    const held = this.held.find((h) => h.ask.id === id);
    if (!held) return null;
    if (decision === "once") for (const k of held.keys) this.allowed.set(k, this.now() + ALLOWED_FOR_MS);
    this.drop(id);
    return held.ask;
  }

  forget(terminalId: string): void {
    if (!this.held.some((h) => h.ask.terminalId === terminalId)) return;
    this.held = this.held.filter((h) => h.ask.terminalId !== terminalId);
    this.changed(this.all());
  }

  clear(): void {
    this.held = [];
    this.allowed.clear();
    this.changed([]);
  }

  private drop(id: string): void {
    this.held = this.held.filter((h) => h.ask.id !== id);
    this.changed(this.all());
  }
}

const KIND: Record<SecretRule, string> = { private_key: "private key", provider_key: "API key", token: "access token", connection_string: "password in a connection address", assigned_secret: "possible secret" };
const where = (a: SecretAsk) => a.places.map((p) => `${p.path}:${p.line} (${KIND[p.rule]})`).join(", ") + (a.more ? ` and ${a.more} more` : "");

/** What its agent is told. */
export const secretAnswerWords = (a: SecretAsk, decision: "once" | "keep"): string =>
  decision === "once"
    ? `The user allowed that ${a.operation} once, with ${where(a)}. Run the same git command again within 10 minutes.`
    : `The user wants this kept out of the ${a.operation}: ${where(a)}. Take the value out of the files${a.operation === "push" ? " and out of the commits that hold it" : ""}, keep it somewhere git ignores, and ${a.operation} again. Don't go around the check.`;
