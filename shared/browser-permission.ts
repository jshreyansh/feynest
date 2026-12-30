/**
 * How freely agents act in browser tiles: the level, what counts as a step
 * that can't be undone, and whether a step asks the person first
 * (docs/architecture/browser-agents.md, "Asking before risky steps").
 *
 * Pure: main decides with these (electron/browser-service.ts), the window
 * shows them. Decided 2026-11-29: the default is "big"; paying and password or
 * security changes ask at every level, even Full access.
 */

/** From most guarded to most open. */
export const BROWSER_LEVELS = ["look", "every", "big", "full"] as const;
export type BrowserLevel = (typeof BROWSER_LEVELS)[number];
export const DEFAULT_BROWSER_LEVEL: BrowserLevel = "big";

export function isBrowserLevel(v: unknown): v is BrowserLevel {
  return typeof v === "string" && (BROWSER_LEVELS as readonly string[]).includes(v);
}

/** Where levels are set: the workdesk's default, one agent's, one tile's, and the site's rule. */
export interface BrowserLevelSettings {
  workdesk?: BrowserLevel | null;
  agent?: BrowserLevel | null;
  tile?: BrowserLevel | null;
  /** The level the page's site has a rule for (siteRuleFor), if any. */
  site?: BrowserLevel | null;
}

const rank = (l: BrowserLevel) => BROWSER_LEVELS.indexOf(l);

/**
 * The level an agent acts at on a tile. The agent's and the tile's are both
 * limits: when both are set the more guarded wins, so making a tile Full
 * access doesn't free an agent kept to Look only. With neither, the workdesk's.
 * A site's rule takes the workdesk's place on that site, and is a limit too:
 * a bank kept to Look only stays so on a tile or for an agent with Full access,
 * while an agent kept to Look only stays so on a site allowed Full access.
 */
export function effectiveLevel(s: BrowserLevelSettings): BrowserLevel {
  const agent = isBrowserLevel(s.agent) ? s.agent : null;
  const tile = isBrowserLevel(s.tile) ? s.tile : null;
  const site = isBrowserLevel(s.site) ? s.site : null;
  const set = [agent, tile, site].filter((l): l is BrowserLevel => l !== null);
  if (site) return set.reduce((a, b) => (rank(a) <= rank(b) ? a : b));
  if (agent && tile) return rank(agent) <= rank(tile) ? agent : tile;
  return agent ?? tile ?? (isBrowserLevel(s.workdesk) ? s.workdesk : DEFAULT_BROWSER_LEVEL);
}

/**
 * What a step would do that can't easily be undone. "big" kinds ask at Ask
 * for big steps; "always" kinds ask at every level (money and passwords can't
 * be switched off; the rest can be per site, under Full access).
 */
export type RiskKind =
  | "send" | "submit" | "post" | "delete" | "publish"
  | "pay" | "security" | "delete_forever" | "account" | "share"
  | "script" | "sign_in";
const RISK_KINDS: ReadonlySet<RiskKind> = new Set(["send", "submit", "post", "delete", "publish", "pay", "security", "delete_forever", "account", "share", "script", "sign_in"]);
export const ALWAYS_ASK: ReadonlySet<RiskKind> = new Set(["pay", "security", "delete_forever", "account", "share"]);
/** Never switched off, at any level or site. */
export const NEVER_OFF: ReadonlySet<RiskKind> = new Set(["pay", "security"]);
/** The rest of the always-ask set: a site's rule may stop them asking there, under Full access only. */
export const SWITCHABLE: ReadonlySet<RiskKind> = new Set(["delete_forever", "account", "share"]);

export interface Risk {
  kind: RiskKind;
  /** What the person reads: the button's name, or the key and where. */
  label: string;
}

/** What the page script tells of the thing a click lands on (shared/browser-page-script.ts riskInfo). */
export interface ClickInfo {
  /** Accessible name or visible words of the button, link or menu item. */
  name: string;
  role: string;
  tag: string;
  /** <input>/<button> type. */
  type?: string;
  /** It submits a form: a submit button or input, or a button with no type inside one. */
  submits?: boolean;
  /** That form's method (lower case). */
  method?: string;
  /** Password fields in that form: 2 or more is a password change. */
  passwords?: number;
  /** What the step would send: the fields around it, as the page has them now (preview). */
  fields?: AskField[];
}

/** What has the keyboard, for a key press (shared/browser-page-script.ts focusRisk). */
export interface FocusInfo {
  tag: string;
  type?: string;
  editable: boolean;
  /** A one-line field (not a textarea or editable text). */
  singleLine: boolean;
  inForm: boolean;
  method?: string;
  passwords?: number;
  /** The form's submit button name, or a nearby Send/Post/Reply-like button's. */
  action?: string;
  /** What Enter would send: the fields around the keyboard (preview). */
  fields?: AskField[];
}

const W = (words: string) => new RegExp(`(^|[^\\p{L}\\p{N}])(${words})($|[^\\p{L}\\p{N}])`, "iu");

/** First match wins, most serious first. Words in English and a few other languages the owner may meet. */
const RULES: Array<[RiskKind, RegExp]> = [
  ["pay", W("pay|pay now|buy|buy now|purchase|checkout|check out|place (your )?order|order now|complete (order|purchase)|confirm (payment|purchase|order)|subscribe|start (free )?trial|donate|add payment|pagar|comprar|payer|acheter|bezahlen|kaufen|付款|支付|购买|下单")],
  ["security", W("(change|reset|update|set|new) (your )?password|change email|two[- ]factor|2fa|security key|passkey|recovery (email|phone|codes?)|sign out (of )?(all|every)")],
  ["delete_forever", W("delete (forever|permanently)|permanently delete|empty (trash|bin)|erase|destroy|delete (my |your |this )?account|close (my |your )?account|deactivate|永久删除|彻底删除")],
  ["account", W("sign up|create (an |new |your )?account|register|join now|get started free|注册|创建账号")],
  ["share", W("share|invite|add people|change access|make public|anyone with the link|publish to (the )?web|grant access|transfer ownership|give access|共享|分享|邀请")],
  ["send", W("send|send now|send message|send email|enviar|envoyer|senden|absenden|发送|傳送")],
  ["post", W("post|tweet|publish post|comment|repost|retweet|发表")],
  ["publish", W("publish|go live|deploy|release|merge( pull request)?|发布")],
  ["delete", W("delete|remove|trash|discard|eliminar|supprimer|löschen|删除|移除")],
  ["submit", W("submit|confirm|finish|done and submit|enviar respuesta|soumettre|提交")],
];

/** The words matched against: one line, without keyboard-shortcut hints like "(⌘Enter)". */
function clean(name: string): string {
  return name
    .replace(/[‎‏‪-‮]/g, "")
    .replace(/\((?:[^)]*(?:⌘|ctrl|cmd|enter)[^)]*)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function byWords(name: string): RiskKind | null {
  const n = clean(name);
  if (!n) return null;
  for (const [kind, re] of RULES) if (re.test(n)) return kind;
  return null;
}

/** Things that act when clicked; a heading or text that merely says "Delete" doesn't. */
const ACTIVE_ROLES = new Set(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "tab", "switch"]);

/** What a click would do, or null when it's an ordinary click. */
export function clickRisk(c: ClickInfo): Risk | null {
  const label = clean(c.name) || (c.submits ? "Submit" : "");
  const active = c.submits || ACTIVE_ROLES.has(c.role) || c.tag === "button" || c.tag === "a" || (c.tag === "input" && /^(submit|button|image|reset)$/i.test(c.type ?? ""));
  if (!active) return null;
  if (c.submits && (c.passwords ?? 0) >= 2) return { kind: "security", label: label || "Change password" };
  const kind = byWords(c.name);
  if (kind) {
    // A link that only says "Share" or "Reply" usually opens a panel; it's a button that does it.
    if (c.tag === "a" && c.role === "link" && !c.submits && (kind === "share" || kind === "post")) return null;
    return { kind, label };
  }
  // A form sent to the server (not a search, which is a GET) is a submit, whatever its button says.
  if (c.submits && c.method === "post") return { kind: "submit", label: label || "Submit" };
  return null;
}

/* ---------- what a page script would do ---------- */

/** Runs something on the page: a click, a form, a key, or a call whose name is worked out as it runs. */
const SCRIPT_FIRES = /\b(?:click|submit|requestSubmit|dispatchEvent|eval|Function|atob|fromCharCode)\b|\]\s*\(|\\x[0-9a-fA-F]{2}|\\u\{?[0-9a-fA-F]{2}/;
/** Talks to a server itself, or fills a field: the page's controls don't say what for, only its words do. */
const SCRIPT_SENDS = /\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|axios|ajax)\b|\.value\s*=(?!=)|\bsetAttribute\b|\bsetRangeText\b|\bexecCommand\b/;
/** Finds what it acts on without a plain quoted name for it, so which control that is can't be told from its text. */
const SCRIPT_REACHES = /\b(?:forms|activeElement|elements?FromPoint)\b|(?:querySelector(?:All)?|getElement\w*)\s*\(\s*(?!(['"`])(?:(?!\1|\$\{)[^])*\1\s*\))/;
const SCRIPT_WORDS: Array<[RiskKind, RegExp]> = [
  ["pay", W("payments?|charge")],
  ["security", W("passwords?|passwd|passcode")],
];
/** More quoted text than this and the script isn't matched name by name: every control on the page counts. */
const MAX_SCRIPT_NAMES = 200;

/** What to look up on the page before a script that acts on it runs (ScriptTargets). */
export interface ScriptProbe {
  /** The script's quoted text: selectors, ids and names among it. */
  names: string[];
  /** Every control counts, not only those named. */
  all: boolean;
  /** It may send the form a named field is in. */
  forms: boolean;
}

/** The page's controls a script may act on (shared/browser-page-script.ts scriptTargets). */
export interface ScriptTargets {
  controls: ClickInfo[];
  /** Not found by name: every control on the page, so one of them being risky says less. */
  broad: boolean;
}

/** What to look up for a script, or null when it fires nothing on the page. */
export function scriptProbe(script: string): ScriptProbe | null {
  if (!SCRIPT_FIRES.test(script) && !SCRIPT_SENDS.test(script)) return null;
  // Every stretch between two quotes of a kind, inside or outside a string: an odd apostrophe
  // can't shift the rest out of step, and code read as a selector simply matches nothing.
  const names = new Set<string>();
  for (const quote of [/(?<!\\)'/, /(?<!\\)"/, /(?<!\\)`/]) {
    for (const part of script.split(quote).slice(1)) {
      const name = part.replace(/\\(['"`\\])/g, "$1").trim();
      if (name && name.length <= 300) names.add(name);
    }
  }
  const many = names.size > MAX_SCRIPT_NAMES;
  return { names: many ? [] : [...names], all: many || SCRIPT_REACHES.test(script), forms: /submit|\bEnter\b|Keyboard|key(?:down|press|up)/i.test(script) };
}

/**
 * What a page script would do, so that paying and password or security changes
 * ask at every level through a script as they do through a click. A script that
 * only reads is an ordinary one ("script"). One that acts is judged by its own
 * words ("payNow", "/checkout") and by the controls it goes for.
 *
 * It reads the script; it doesn't contain it. A script written to hide what it
 * does can get past, as it could past a person reading it.
 */
export function scriptRisk(script: string, targets: ScriptTargets | null): Risk {
  const plain: Risk = { kind: "script", label: "Run a script on the page" };
  if (!scriptProbe(script)) return plain;
  if (targets?.controls.some((c) => c.type === "password")) return { kind: "security", label: "Run a script that uses a password field" };
  const pressed = SCRIPT_FIRES.test(script) ? (targets?.controls ?? []).map(clickRisk).filter((r): r is Risk => r !== null) : [];
  const press = (kinds: ReadonlySet<RiskKind>): Risk | null => {
    const risk = pressed.find((r) => kinds.has(r.kind));
    return risk ? { kind: risk.kind, label: `Run a script that may press "${risk.label}"` } : null;
  };
  const never = press(NEVER_OFF);
  if (never) return never;
  // Names in code read as words: "payNow", "change-password", "add_payment". An observable's .subscribe() isn't a purchase.
  const words = script.replace(/\.subscribe\s*\(/g, "(").replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").replace(/[_-]+/g, " ");
  for (const [kind, re] of [...RULES.filter(([k]) => NEVER_OFF.has(k)), ...SCRIPT_WORDS]) {
    const said = re.exec(words);
    if (said) return { kind, label: kind === "pay" ? `Run a script that may pay ("${said[2]}")` : `Run a script that may change a password or security setting ("${said[2]}")` };
  }
  // Last: a site may allow sharing without asking, which mustn't hide paying above.
  return (targets && !targets.broad && press(SWITCHABLE)) || plain;
}

/** A key chord's parts, as browser_act takes them ("Meta+Enter"). */
function parts(chord: string): { mods: Set<string>; key: string } {
  const bits = chord.split("+").map((b) => b.trim().toLowerCase()).filter(Boolean);
  const key = bits.pop() ?? "";
  return { mods: new Set(bits.map((m) => (m === "cmd" || m === "command" ? "meta" : m === "ctrl" ? "control" : m === "option" ? "alt" : m))), key };
}

/**
 * What a key press would do. Enter in a one-line field of a form sent to the
 * server submits it; Enter in a message box with a Send-like button beside it
 * sends; Cmd or Ctrl+Enter in anything editable sends (Gmail, Slack).
 */
export function keyRisk(chord: string, f: FocusInfo | null): Risk | null {
  if (!f) return null;
  const { mods, key } = parts(chord);
  if (key !== "enter" && key !== "return") return null;
  if ((mods.has("meta") || mods.has("control")) && f.editable) {
    return { kind: (f.action && byWords(f.action)) || "send", label: `${chord} (${clean(f.action ?? "") || "send"})` };
  }
  if (mods.size > 0 && !(mods.size === 1 && mods.has("shift"))) return null;
  if (mods.has("shift") && !f.singleLine) return null; // Shift+Enter is a new line in a message box.
  if (f.singleLine && f.inForm) {
    if ((f.passwords ?? 0) >= 2) return { kind: "security", label: `Enter (${clean(f.action ?? "") || "change password"})` };
    const kind = f.action ? byWords(f.action) : null;
    if (kind) return { kind, label: `Enter (${clean(f.action!)})` };
    if (f.method === "post") return { kind: "submit", label: `Enter (${clean(f.action ?? "") || "submits the form"})` };
    return null;
  }
  if (!f.singleLine && f.editable && f.action) {
    const kind = byWords(f.action);
    if (kind === "send" || kind === "post") return { kind, label: `Enter (${clean(f.action)})` };
  }
  return null;
}

/** What a step is, for deciding: a change with no risk found, or one that is risky. */
export type StepKind = "change" | "navigate";

/**
 * Whether a change asks first at this level.
 * - look and every: any change asks (look offers only "once").
 * - big: risky steps ask; a page script (eval) asks, since it can do anything.
 * - full: only the always-ask set asks.
 */
export function asks(level: BrowserLevel, risk: Risk | null, siteAllows?: readonly RiskKind[]): boolean {
  if (level === "look" || level === "every") return true;
  if (!risk) return false;
  if (level === "big") return true;
  // Under Full access a site's rule may stop deleting for good, new accounts or sharing asking there.
  if (SWITCHABLE.has(risk.kind) && siteAllows?.includes(risk.kind)) return false;
  return ALWAYS_ASK.has(risk.kind);
}

/**
 * One thing the step would send, as the page has it now: a field's label and
 * value, the recipients of a message, or the script to be run. Passwords and
 * card numbers never come through (shared/browser-page-script.ts fieldsNear).
 */
export interface AskField {
  label: string;
  value: string;
  /** "to": a message's recipients; "code": a script, shown as code. */
  kind?: "to" | "code";
}

/** What will happen, shown with the ask: what goes with the step and a picture of where it lands. */
export interface AskPreview {
  /** Up to MAX_PREVIEW_FIELDS. */
  fields?: AskField[];
  /** The page as it is now (a JPEG), and where on it the click lands, in its pixels. */
  shot?: { data: string; width: number; height: number; mark?: { x: number; y: number } };
}
export const MAX_PREVIEW_FIELDS = 12;
export const MAX_FIELD_CHARS = 400;

/** What the person is asked, as main sends it to the window. */
export interface BrowserAsk {
  id: string;
  cardId: string;
  /** The workdesk the tile is on, so only that workdesk's manager is asked too. */
  workdeskId?: string;
  /** The asking agent, as a terminal ref ("terminal:123"). */
  actor: string;
  level: BrowserLevel;
  /** The risky step's kind, or null when the level asks for every change. */
  kind: RiskKind | null;
  /** One line: "Click "Send"", "Press Enter (Submit)", "Run a script on the page", or the batch's steps. */
  what: string;
  /** Up to 20 lines: the steps of the batch, when the whole batch is asked about. */
  steps?: string[];
  url: string;
  /** Epoch ms. */
  at: number;
  /** The answers the person may give (answersFor): always "once" and "deny". */
  answers: BrowserAnswer[];
  preview?: AskPreview;
  /** The words of the agent's task this step goes against ("Never send a real email"): it asks whatever the level (taskConflict). */
  mismatch?: string;
}

/**
 * The person's answer. "once": this step. "task": this agent, this site and
 * this kind of step, until its terminal closes or TASK_APPROVAL_MS. "site": any
 * agent on this workdesk, this site and kind, until the person removes it.
 */
export const BROWSER_ANSWERS = ["once", "task", "site", "deny"] as const;
export type BrowserAnswer = (typeof BROWSER_ANSWERS)[number];
export function isBrowserAnswer(v: unknown): v is BrowserAnswer {
  return typeof v === "string" && (BROWSER_ANSWERS as readonly string[]).includes(v);
}

/** How long an approval "for this task" lasts at most. */
export const TASK_APPROVAL_MS = 2 * 60 * 60_000;

/**
 * The site an approval is for: the page's host name ("mail.google.com"), so
 * mail and docs on one domain are apart. Only web pages: a file or an
 * internal page has none, and is asked about each time.
 */
export function approvalHost(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * What the person may answer. Paying and password or security changes, and an
 * ask for every change (kind null), are "once" only: nothing standing.
 */
export function answersFor(ask: { kind: RiskKind | null; url: string; mismatch?: string; forceOnceOnly?: boolean }): BrowserAnswer[] {
  // A step the agent's task goes against, or a bank/payment sign-in, is only ever allowed once.
  if (!ask.kind || NEVER_OFF.has(ask.kind) || !approvalHost(ask.url) || ask.mismatch || ask.forceOnceOnly) return ["once", "deny"];
  return ["once", "task", "site", "deny"];
}

/** A standing yes: for one agent's task, or for a site on the workdesk. */
export interface BrowserApproval {
  id: string;
  scope: "task" | "site";
  /** task: the agent it's for ("terminal:1"). site: the agent that first asked (shown only). */
  actor: string;
  host: string;
  kind: RiskKind;
  /** The step it was given for, as the person read it. */
  what: string;
  /** Epoch ms it was given. */
  at: number;
  /** task: when it ends. */
  until?: number;
}

export function isBrowserApproval(v: unknown): v is BrowserApproval {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return typeof a.id === "string" && a.id.length > 0 && a.id.length <= 80
    && (a.scope === "task" || a.scope === "site")
    && typeof a.actor === "string" && a.actor.length <= 80
    && typeof a.host === "string" && approvalHost(`https://${a.host}/`) === a.host
    && typeof a.kind === "string" && RISK_KINDS.has(a.kind as RiskKind) && !NEVER_OFF.has(a.kind as RiskKind)
    && typeof a.what === "string" && a.what.length <= 300
    && typeof a.at === "number" && Number.isFinite(a.at)
    && (a.scope === "site" ? a.until === undefined : typeof a.until === "number" && Number.isFinite(a.until));
}

/** The approval that lets `actor` do a step of `kind` on `url` without asking, if any. */
export function standingApproval(approvals: readonly BrowserApproval[] | undefined, actor: string, url: string, kind: RiskKind, now: number): BrowserApproval | null {
  const host = approvalHost(url);
  if (!host || !approvals || NEVER_OFF.has(kind)) return null;
  return approvals.find((a) => isBrowserApproval(a) && a.host === host && a.kind === kind && (a.scope === "site" || (a.actor === actor && (a.until ?? 0) > now))) ?? null;
}

/** The standing approval an answer gives, or null for "once" and "deny" (and what can't stand). */
export function approvalFrom(ask: Pick<BrowserAsk, "actor" | "kind" | "url" | "what">, answer: BrowserAnswer, now: number, id: string): BrowserApproval | null {
  if (answer !== "task" && answer !== "site") return null;
  const host = approvalHost(ask.url);
  if (!host || !ask.kind || NEVER_OFF.has(ask.kind)) return null;
  return { id, scope: answer, actor: ask.actor, host, kind: ask.kind, what: ask.what.slice(0, 300), at: now, ...(answer === "task" ? { until: now + TASK_APPROVAL_MS } : {}) };
}

/** What main reads from the window before an agent's action on a tile: the levels, the site rules and the standing approvals. */
export interface BrowserActRules extends BrowserLevelSettings {
  /** The workdesk's site approvals and this agent's task approvals. */
  approvals?: BrowserApproval[];
  /** The workdesk's site rules, by host: main picks the one for each step's page (siteRuleFor). */
  siteRules?: Record<string, SiteRule>;
}

/* ---------- site rules ---------- */

/** How agents act on one site, whatever the workdesk's level: set by the person, saved with the workdesk. */
export interface SiteRule {
  /** The level here; absent: the workdesk's. */
  level?: BrowserLevel;
  /** Under Full access, which of SWITCHABLE don't ask here. Never paying or passwords. */
  allow?: RiskKind[];
}

/** A site rule as the person may save it, or null: anything else is dropped, never read as a freer rule. */
export function cleanSiteRule(v: unknown): SiteRule | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const level = isBrowserLevel(r.level) ? r.level : undefined;
  const allow = Array.isArray(r.allow) ? [...new Set(r.allow.filter((k): k is RiskKind => typeof k === "string" && SWITCHABLE.has(k as RiskKind)))] : [];
  if (!level && !allow.length) return null;
  return { ...(level ? { level } : {}), ...(allow.length ? { allow } : {}) };
}

/** A host a rule may be kept for ("mail.google.com"). */
export function isRuleHost(host: unknown): host is string {
  return typeof host === "string" && host.length <= 253 && approvalHost(`https://${host}/`) === host;
}

/**
 * Banks and payment sites: agents only look there until the person says otherwise
 * (a rule of their own for the site). Matched on the host name: any part with
 * "bank" in it, and well-known payment, brokerage and wallet services.
 */
const MONEY_HOST = /(^|\.)[a-z0-9-]*bank[a-z0-9-]*\.|\.bank$|(^|\.)(paypal|venmo|wise|transferwise|revolut|stripe|coinbase|binance|kraken|robinhood|schwab|fidelity|vanguard|etrade|interactivebrokers|ibkr|chase|wellsfargo|citi|citibank|americanexpress|amex|capitalone|discover|barclays|santander|natwest|lloydsbank|monzo|n26|alipay|klarna|afterpay|affirm|zelle|cash|squareup|ally|usbank|pnc|icbc|ccb|abchina|cmbchina|unionpay|paytm|razorpay|phonepe|sbi|onlinesbi|kotak|kotak811|bhimupi|npci|mobikwik|cred|billdesk|ccavenue|payu|cashfree|adyen|payoneer|skrill|westernunion|moneygram|remitly)\.[a-z.]+$|^(pay|payments|wallet)\.google\.com$/;
export function isMoneySite(host: string): boolean {
  return MONEY_HOST.test(host.toLowerCase());
}

/**
 * The rule for a page: the person's for its host, or for a domain it's part of
 * (the longest that has one); else, for a bank or payment site, Look only.
 */
export function siteRuleFor(rules: Record<string, SiteRule> | undefined, url: string): { host: string; rule: SiteRule; builtin: boolean } | null {
  const host = approvalHost(url);
  if (!host) return null;
  const labels = host.split(".");
  // The host itself, then each domain it's in, down to two labels ("google.com").
  for (let i = 0; i === 0 || i < labels.length - 1; i++) {
    const key = labels.slice(i).join(".");
    const rule = rules && Object.prototype.hasOwnProperty.call(rules, key) ? cleanSiteRule(rules[key]) : null;
    if (rule) return { host: key, rule, builtin: false };
  }
  return isMoneySite(host) ? { host, rule: { level: "look" }, builtin: true } : null;
}

/* ---------- does a step go against the agent's task ---------- */

/** The person's words for the task an agent is on (shared/task.ts), as main reads them. */
export interface TaskWords {
  title: string;
  body: string;
  doneWhen?: string[];
  /** The part the agent is on, if it's on one. */
  part?: string;
  /** What to leave alone. */
  leaveAlone?: string;
}

/** Words for doing each kind of step, in English and Chinese. */
const DOING: Partial<Record<RiskKind, { en: string; zh: string }>> = {
  send: { en: "send|sends|sending|sent|e-?mail (?:it|them|him|her)", zh: "发送|发出|寄出" },
  submit: { en: "submit|submits|submitting|submitted", zh: "提交" },
  post: { en: "post|posts|posting|posted|tweet|tweets|tweeted|comment|comments", zh: "发帖|发表|评论" },
  publish: { en: "publish|publishes|publishing|published|release|releases|deploy|deploys|go live", zh: "发布|上线" },
  delete: { en: "delete|deletes|deleting|deleted|remove|removes|removing|removed|trash|trashes|trashed", zh: "删除|移除" },
  delete_forever: { en: "delete|deletes|deleting|deleted|erase|erases|erased|empty (?:the )?(?:trash|bin)", zh: "删除|永久删除" },
  pay: { en: "pay|pays|paying|paid|buy|buys|buying|bought|purchase|purchases|purchasing|purchased|order|orders|ordering|ordered", zh: "付款|支付|购买|下单" },
  security: { en: "password|passwords|2fa|two-factor|security settings?", zh: "密码" },
  account: { en: "sign up|signs up|signing up|register|registers|registering|create (?:an |a new |new )?accounts?", zh: "注册|创建账号" },
  share: { en: "share|shares|sharing|shared|invite|invites|inviting|invited", zh: "共享|分享|邀请" },
  script: { en: "script|scripts", zh: "脚本" },
  sign_in: { en: "sign in|signs in|signing in|signed in|log in|logs in|logging in|logged in|login|authenticate", zh: "登录|登入" },
};
const NOT_EN = "don['’]?t|do not|does not|doesn['’]?t|never|not|no|without|avoid|nothing|nobody|must not|mustn['’]?t|shouldn['’]?t|should not|cannot|can['’]?t|stop before|instead of";
const NOT_ZH = "不要|别|不能|不可|禁止|切勿|勿|不得|不";
const B = "(?:^|[^\\p{L}\\p{N}])";
const E = "(?=$|[^\\p{L}\\p{N}])";

/** Sentences, as a person wrote them: split at full stops, line ends and semicolons. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?。！？；;])\s+|\n+/u).map((x) => x.trim()).filter(Boolean);
}

/**
 * Whether a risky step goes against the task the agent is on, by its words
 * (rules first; a model check may come later). Returns the sentence it goes
 * against, or null. It errs toward asking: a sentence that says not to do
 * this kind of thing ("Never send a real email", "Nothing real gets sent or
 * submitted"), anything about it in what to leave alone, or a task to draft
 * that never says to send.
 */
export function taskConflict(kind: RiskKind, task: TaskWords | null | undefined): string | null {
  if (!task) return null;
  const verbs = DOING[kind];
  if (!verbs) return null;
  const doing = new RegExp(`${B}(?:${verbs.en})${E}|${verbs.zh}`, "iu");
  const refused = new RegExp(`${B}(?:${NOT_EN})${E}[^.!?;。！？；\\n]{0,48}?${B}(?:${verbs.en})${E}|(?:${NOT_ZH})[^。！？；\\n]{0,10}?(?:${verbs.zh})`, "iu");
  const said = [task.title, task.body, ...(task.doneWhen ?? []), task.part ?? ""].join("\n");
  for (const line of sentences(said)) if (refused.test(line)) return line.slice(0, 200);
  for (const line of sentences(task.leaveAlone ?? "")) if (doing.test(line)) return line.slice(0, 200);
  if (kind === "send" || kind === "post" || kind === "submit") {
    const draft = sentences(said).find((l) => new RegExp(`${B}(?:draft|drafts|drafted|drafting)${E}|草稿`, "iu").test(l));
    const asked = sentences(said).some((l) => doing.test(l) && !refused.test(l));
    if (draft && !asked) return draft.slice(0, 200);
  }
  return null;
}

/** How long an agent's call waits for an answer before it's told to come back (under Codex's 60 s tool limit). */
export const ASK_WAIT_MS = 45_000;
