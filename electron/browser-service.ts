/**
 * Agents' browser actions, carried out in the main process
 * (docs/architecture/browser-agents.md).
 *
 * The window says which tile is which (its page, its backend, whether its
 * profile lets agents act); main checks the page really is a guest of Feynest's
 * own window and does the action itself: on the page through its driver
 * (electron/browser-driver.ts), or through the connected-browser broker.
 *
 * Several agents can read a page at once; one at a time may change it, for as
 * long as it keeps acting (a lease). The person always wins: their own click or
 * key on the page pauses agents there, and Stop on the tile keeps them off.
 */
import { MAX_STEPS, isReadOnlyStep, touchesFieldValue, type ActStep, type Target } from "../shared/browser-act";
import {
  READ_ONLY_BROWSER_ACTIONS,
  capabilityForBrowserAction,
  isBrowserActionName,
  validateBrowserActionRequest,
  type BrowserActionName,
  type BrowserActionRequest,
  type BrowserActionResult,
  type BrowserBackendKind,
  type BrowserControllerCapability,
  type BrowserNodeBinding,
} from "../shared/browser-controller";
import { DriverError, PageDriver, type DriverPage, type ReportedInput } from "./browser-driver";
import { pageEvents, type DownloadEvent, type PageEvent, type PageEvents } from "./browser-page-events";
import { BrowserActionRecorder, within } from "./browser-action-log";
import { actionLine, type BrowserActionEntry } from "../shared/browser-action-log";
import {
  extractExactOriginSite,
  isChromeManagedSignInHost,
  type AgentLoginCandidate,
  type CredentialSource,
  type SignInOutcome,
} from "../shared/browser-logins";
import {
  ASK_WAIT_MS,
  MAX_FIELD_CHARS,
  MAX_PREVIEW_FIELDS,
  answersFor,
  approvalFrom,
  asks,
  clickRisk,
  effectiveLevel,
  keyRisk,
  siteRuleFor,
  standingApproval,
  scriptProbe,
  scriptRisk,
  taskConflict,
  type AskField,
  type AskPreview,
  type BrowserActRules,
  type BrowserAnswer,
  type BrowserApproval,
  type BrowserAsk,
  type BrowserLevel,
  type ClickInfo,
  type FocusInfo,
  type Risk,
  type TaskWords,
} from "../shared/browser-permission";

/** What main needs of a tile's page; an Electron guest webContents in the app. */
export interface GuestPage {
  readonly id?: number;
  isDestroyed(): boolean;
  getType(): string;
  /** The window that embeds it; must be Feynest's own. */
  readonly hostWebContents: unknown;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  readonly navigationHistory: { goBack(): void; goForward(): void };
  reload(): void;
  focus?(): void;
  readonly debugger?: DriverPage["debugger"];
  on?(event: "input-event", listener: (event: unknown, input: ReportedInput) => void): unknown;
  once?(event: "destroyed", listener: () => void): unknown;
  /** Off, the page keeps drawing and taking input though its window is covered or in the background. */
  setBackgroundThrottling?(allowed: boolean): void;
}

type Throttled = { setBackgroundThrottling?(allowed: boolean): void; isDestroyed?(): boolean };

function setThrottling(contents: unknown, allowed: boolean): void {
  const c = contents as Throttled | null;
  if (!c || typeof c.setBackgroundThrottling !== "function" || c.isDestroyed?.()) return;
  c.setBackgroundThrottling(allowed);
}

/** The driver's surface the service uses; a fake in tests. */
export type Driver = Pick<
  PageDriver,
  | "snapshot" | "find" | "screenshot" | "readText" | "waitFor" | "handleDialog" | "pointOf" | "pointFromShot" | "mouse" | "hover" | "drag" | "wheel"
  | "press" | "typeKeys" | "insertText" | "viewportCenter" | "drawable" | "refIsPassword" | "refIsEditable" | "describe" | "clearField" | "selectOptions" | "isChecked" | "setFiles"
  | "focusIsPassword" | "isOwnInput" | "checkpoint" | "dialog" | "clickInfoOf" | "clickInfoAt" | "scriptTargets" | "focusInfo"
> & Partial<Pick<
  PageDriver,
  "refIsCard" | "focusIsCard" | "generation" | "findLoginForm" | "getFrameUrl" | "focusLoginField" | "verifyLoginFieldFocus" | "insertVerifiedLoginText" | "clearAllLoginPasswords" | "submitLoginForm" | "hasVisiblePasswordField"
>>;

/**
 * Asks the person before a step that can't be undone, at the agent's level on this tile
 * (shared/browser-permission.ts). Each resolves when the step may go ahead and throws a
 * DriverError (not_allowed, awaiting_approval) when it may not.
 */
export interface StepGuard {
  readonly level: BrowserLevel;
  /**
   * A click on this; `fallback` names it when the page couldn't. `point`: where it lands
   * (viewport CSS pixels), for the picture shown with the ask.
   */
  click(info: ClickInfo | null, fallback: string, point?: () => Promise<{ x: number; y: number }>): Promise<void>;
  /** A key chord, with what has the keyboard. */
  key(chord: string, focus: FocusInfo | null): Promise<void>;
  /** Any other change: navigating, a page script, or a whole batch at Look only / Ask for every step. `fields`: what goes with it. */
  change(what: string, risk: Risk | null, steps?: string[], fields?: AskField[]): Promise<void>;
}

/** Where an action goes: the tile's page, or a connected tab. */
export interface BrowserTarget {
  binding: BrowserNodeBinding;
  /** The managed tile's guest page; null when it isn't mounted. */
  page: GuestPage | null;
  /** Its driver, made when first needed. */
  driver?: () => Driver;
  /** Asks the person first when a step needs it; absent for the person's own actions. */
  guard?: StepGuard;
}

export interface BrowserBackendAdapter {
  kind: BrowserBackendKind;
  capabilities: ReadonlySet<BrowserControllerCapability>;
  execute(target: BrowserTarget, request: BrowserActionRequest): Promise<unknown>;
}

/** Validates, picks the backend, and reports what happened in one shape. */
export class BrowserController {
  private readonly adapters = new Map<BrowserBackendKind, BrowserBackendAdapter>();

  register(adapter: BrowserBackendAdapter): void {
    this.adapters.set(adapter.kind, adapter);
  }

  async execute(target: BrowserTarget, actionInput: string, params: Record<string, unknown> = {}): Promise<BrowserActionResult> {
    const kind = target.binding.kind;
    if (!isBrowserActionName(actionInput)) {
      return failure(kind, "navigate", "invalid_request", `Unknown browser action: ${actionInput}`, false);
    }
    const action: BrowserActionName = actionInput;
    const capability = capabilityForBrowserAction(action);
    const adapter = this.adapters.get(kind);
    if (!adapter) return failure(kind, capability, "backend_unavailable", `Browser backend is unavailable: ${kind}`, true);
    if (!adapter.capabilities.has(capability)) {
      return failure(kind, capability, "capability_missing", `The ${kind} browser backend does not support ${capability}`, false);
    }
    const invalid = validateBrowserActionRequest(action, params);
    if (invalid) return failure(kind, capability, "invalid_request", invalid, false);
    try {
      const data = await adapter.execute(target, { action, params });
      return { ok: true, backend: kind, capability, data };
    } catch (error) {
      const code = error instanceof DriverError ? error.code : undefined;
      return failure(kind, capability, "execution_failed", error instanceof Error ? error.message : String(error), code !== "covered" && code !== "invalid_ref", code);
    }
  }
}

function failure(
  backend: BrowserBackendKind,
  capability: BrowserControllerCapability,
  code: Extract<BrowserActionResult, { ok: false }>["error"]["code"],
  message: string,
  retryable: boolean,
  reason?: string,
): BrowserActionResult {
  return { ok: false, backend, capability, error: { code, message, retryable, ...(reason ? { reason } : {}) } } as BrowserActionResult;
}

export interface ManagedDeps {
  /** May this file be given to a page (a file in one of the workdesk's folders)? */
  fileAllowed(path: string): boolean;
  /** Puts text on the clipboard for a paste; returns how to put back what was there. */
  clipboardFor(text: string): () => void;
  /** What pages downloaded and opened (electron/browser-page-events.ts). */
  events?: PageEvents;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long a check step waits for the page to show the box ticked. */
const CHECK_SETTLE_MS = 1000;
const CHECK_SETTLE_STEP_MS = 100;

/**
 * The clipboard is the whole computer's: one paste at a time across every tile, each
 * putting back what was there before the next begins.
 */
let clipboardTurn: Promise<unknown> = Promise.resolve();
function withClipboard<T>(run: () => Promise<T>): Promise<T> {
  const mine = clipboardTurn.catch(() => {}).then(run);
  clipboardTurn = mine.catch(() => {});
  return mine;
}

/** Text going where the keyboard is: refused when that's a password or payment card field, in any frame. */
async function notIntoPassword(d: Driver): Promise<void> {
  if (await d.focusIsPassword()) throw new DriverError("That's a password field: the person types passwords themselves.", "password");
  if (await d.focusIsCard?.()) throw new DriverError("That's a payment card field: the person enters card details themselves.", "card");
}

async function notIntoSensitiveRef(d: Driver, ref: string): Promise<void> {
  if (await d.refIsPassword(ref)) throw new DriverError("That's a password field: the person types passwords themselves.", "password");
  if (await d.refIsCard?.(ref)) throw new DriverError("That's a payment card field: the person enters card details themselves.", "card");
}

const PASTE_CHORD = process.platform === "darwin" ? "Meta+V" : "Control+V";

/** A managed tile: the action runs on its guest page, from main. */
export function managedAdapter(deps: ManagedDeps): BrowserBackendAdapter {
  return {
    kind: "managed",
    capabilities: new Set(["inspect", "navigate", "back", "forward", "reload", "click", "non_portable_eval", "type", "screenshot", "wait"]),
    async execute(target, request) {
      const { page } = target;
      if (!page) throw new Error("Browser tile not found or not mounted");
      const driver = () => {
        if (!target.driver) throw new Error("This page can't be driven");
        return target.driver();
      };
      const p = request.params;
      const guard = target.guard;
      switch (request.action) {
        case "navigate": {
          const targetUrl = String(p.url ?? "").trim();
          let parsedNav: URL;
          try {
            parsedNav = new URL(targetUrl);
          } catch {
            throw new DriverError("navigate requires a valid http:// or https:// URL.", "invalid_request");
          }
          if (parsedNav.protocol !== "http:" && parsedNav.protocol !== "https:") {
            throw new DriverError("navigate only supports http:// and https:// URLs.", "invalid_request");
          }
          await guard?.change(`Go to ${targetUrl}`, null);
          await page.loadURL(targetUrl);
          return { url: page.getURL(), title: page.getTitle() };
        }
        case "read":
          return driver().readText({ maxChars: num(p.maxChars), page: num(p.page) });
        case "back":
          await guard?.change("Go back a page", null);
          page.navigationHistory.goBack();
          return { ok: true };
        case "forward":
          await guard?.change("Go forward a page", null);
          page.navigationHistory.goForward();
          return { ok: true };
        case "reload":
          await guard?.change("Reload the page", null);
          page.reload();
          return { ok: true };
        case "click": {
          if (typeof p.ref === "string") {
            const d = driver();
            if (guard) await guard.click(await d.clickInfoOf(p.ref).catch(() => null), p.ref, () => d.pointOf(p.ref as string));
            const at = await d.pointOf(p.ref, { enabled: true });
            await d.mouse(at.x, at.y);
            return { ok: true, clicked: await d.describe(p.ref).catch(() => p.ref) };
          }
          const selector = p.selector as string;
          if (guard) {
            const info = (await page.executeJavaScript(
              `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const a = e.closest("button,a[href],input,[role=button],[role=link],[role=menuitem]") || e; const f = a.form || a.closest("form"); const ty = (a.getAttribute("type") || "").toLowerCase(); const submits = !!f && (a.tagName === "BUTTON" && (ty === "" || ty === "submit") || a.tagName === "INPUT" && (ty === "submit" || ty === "image")); return { name: (a.getAttribute("aria-label") || a.innerText || a.value || a.getAttribute("title") || "").trim().slice(0, 80), role: a.getAttribute("role") || (a.tagName === "A" ? "link" : a.tagName === "BUTTON" ? "button" : ""), tag: a.tagName.toLowerCase(), type: ty || undefined, submits, method: f ? (f.getAttribute("method") || "get").toLowerCase() : undefined, passwords: f ? f.querySelectorAll("input[type=password]").length : 0 }; })()`,
            ).catch(() => null)) as ClickInfo | null;
            await guard.click(info, selector);
          }
          const clicked = await page.executeJavaScript(
            `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`,
          );
          if (!clicked) throw new Error(`No element matched selector: ${selector}`);
          return { ok: true };
        }
        case "eval": {
          const script = p.script as string;
          if (guard) {
            // A script can do anything a click can, so it asks wherever risky clicks ask. This is
            // the only place it asks (the agents' own prompts don't know the tile's level), so one
            // that would pay or change a password must be seen as that here.
            const probe = scriptProbe(script);
            const risk = scriptRisk(script, probe && (await driver().scriptTargets(probe)));
            await guard.change(risk.label, risk, undefined, [{ label: "Script", value: script.slice(0, MAX_FIELD_CHARS), kind: "code" }]);
          }
          return { result: await page.executeJavaScript(script) };
        }
        case "snapshot": {
          const s = await driver().snapshot({ maxChars: num(p.maxChars), since: p.since === true });
          // A download or a window that came after the agent's last act, told now.
          const did = await pageDid(deps.events, page.id, Number.POSITIVE_INFINITY, false);
          return { url: s.url, title: s.title, snapshot: s.text, truncated: s.truncated, ...(s.changes ? { changes: s.changes } : {}), ...did };
        }
        case "find":
          return { matches: await driver().find(p.query as string) };
        case "screenshot":
          return driver().screenshot({ maxWidth: num(p.maxWidth), quality: num(p.quality) });
        case "wait":
          return { ok: true, saw: await driver().waitFor({ text: str(p.text), gone: str(p.gone), ref: str(p.ref), refGone: str(p.refGone), url: str(p.url) }, num(p.timeoutMs) ?? 10_000) };
        case "dialog":
          return { ok: true, result: await driver().handleDialog(p.accept === true, str(p.promptText)) };
        case "act": {
          const steps = p.steps as ActStep[];
          const d = driver();
          // At Look only and Ask for every step, the person approves the batch as a plan.
          if (guard && (guard.level === "look" || guard.level === "every") && !steps.every((s) => isReadOnlyStep(s))) {
            const lines = await Promise.all(steps.slice(0, MAX_STEPS).map((s) => stepLine(d, s)));
            await guard.change(lines.length === 1 ? lines[0] : `${lines.length} steps`, null, lines);
          }
          return runSteps(d, steps, deps, page.id, guard);
        }
      }
    },
  };
}

/** A page's address now; empty when it's gone. */
function urlOf(page: GuestPage): string {
  try {
    return page.isDestroyed() ? "" : page.getURL();
  } catch {
    return "";
  }
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

async function pointFor(d: Driver, t: Target, enabled = false): Promise<{ x: number; y: number }> {
  return "ref" in t ? d.pointOf(t.ref, { enabled }) : d.pointFromShot(t.screenshot, t.x, t.y);
}

/** A download, as the agent is told of it. */
function downloadNote(e: DownloadEvent) {
  return {
    file: e.file,
    path: e.path,
    state: e.state,
    bytes: e.bytes,
    ...(e.total > 0 && e.state === "progressing" ? { of: e.total } : {}),
  };
}

const OPENED_AS = {
  tile: "a new browser tile (browser_list shows it; it's now your default browser)",
  window: "a separate window (a sign-in or a pop-up): the person finishes what's in it",
  outside: "the person's own browser, outside Feynest",
} as const;

/** How long an act waits at its end for a download its steps started to finish. */
const SETTLE_DOWNLOAD_MS = 15_000;

/** What the page did besides change: downloads (waiting a little for them to finish) and windows opened. */
async function pageDid(events: PageEvents | undefined, pageId: number | undefined, since: number, settle = true) {
  if (!events || pageId === undefined) return {};
  if (settle) await events.waitFor(pageId, since, (evs) => (evs.some((e) => e.kind === "download" && e.state === "progressing") ? null : true), SETTLE_DOWNLOAD_MS);
  const evs = events.take(pageId, since);
  const downloads = evs.filter((e): e is DownloadEvent => e.kind === "download").map(downloadNote);
  const opened = evs.filter((e): e is Extract<PageEvent, { kind: "opened" }> => e.kind === "opened").map((e) => ({ url: e.url, as: OPENED_AS[e.as] }));
  return { ...(downloads.length ? { downloads } : {}), ...(opened.length ? { opened } : {}) };
}

/** Where a run of steps is: its page and when it began, for what the page did since. */
interface RunContext {
  events?: PageEvents;
  pageId?: number;
  since: number;
  guard?: StepGuard;
}

/** One step as the person reads it in an ask: "click button "Send"", "type "Hello…"". */
async function stepLine(d: Driver, s: ActStep): Promise<string> {
  const name = async (ref: string) => d.describe(ref).catch(() => ref);
  const short = (t: string) => JSON.stringify(t.length > 60 ? t.slice(0, 59) + "…" : t);
  switch (s.do) {
    case "click": return "ref" in s ? `click ${await name(s.ref)}` : `click at ${Math.round(s.x)},${Math.round(s.y)}`;
    case "hover": return "ref" in s ? `point at ${await name(s.ref)}` : "point at a spot";
    case "fill": return `fill ${await name(s.ref)} with ${short(s.text)}`;
    case "type": return `type ${short(s.text)}${s.ref ? ` into ${await name(s.ref)}` : ""}`;
    case "press": return `press ${s.keys.join(", ")}`;
    case "paste": return `paste ${short(s.text)}${s.ref ? ` into ${await name(s.ref)}` : ""}`;
    case "select": return `choose ${s.values.join(", ")} in ${await name(s.ref)}`;
    case "check": return `${s.checked ? "tick" : "untick"} ${await name(s.ref)}`;
    case "scroll": return "scroll";
    case "drag": return "drag";
    case "upload": return `give ${s.paths.length} file${s.paths.length === 1 ? "" : "s"} to ${await name(s.ref)}`;
    case "wait": return "wait";
  }
}

/** Keys that could send or submit: only these need to know what has the keyboard. */
const ENTERISH = /(^|\+)(enter|return)$/i;

/** Steps in order, stopping at the first that fails; then what changed on the page. */
export async function runSteps(d: Driver, steps: ActStep[], deps: ManagedDeps, pageId?: number, guard?: StepGuard) {
  const ctx: RunContext = { events: deps.events, pageId, since: deps.events?.now() ?? Date.now(), guard };
  const done: Array<{ step: number; do: string; ok: boolean; note?: string; error?: string; reason?: string }> = [];
  for (const [i, s] of steps.slice(0, MAX_STEPS).entries()) {
    try {
      // Stop, the person's hands, another agent: checked before each step too, so a step that
      // sends no key or click (choosing an option, giving a file) is stopped as well.
      if (!isReadOnlyStep(s)) d.checkpoint?.();
      const note = await runStep(d, s, deps, ctx);
      done.push({ step: i + 1, do: s.do, ok: true, ...(note ? { note } : {}) });
      if (!isReadOnlyStep(s)) await sleep(60);
    } catch (e) {
      done.push({ step: i + 1, do: s.do, ok: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof DriverError ? { reason: e.code } : {}) });
      break;
    }
  }
  const ok = done.length === steps.length && done.every((x) => x.ok);
  const did = await pageDid(ctx.events, ctx.pageId, ctx.since);
  let after: Awaited<ReturnType<Driver["snapshot"]>> | null = null;
  try {
    after = await d.snapshot({ maxChars: 1, since: true });
  } catch {
    // A dialog opened, or the page is gone: said below.
  }
  return {
    ok,
    steps: done,
    ...(after ? { url: after.url, title: after.title } : {}),
    ...(after?.changes ? { changes: after.changes } : { note: "Take browser_snapshot to see the page." }),
    ...(d.dialog ? { dialog: { type: d.dialog.type, message: d.dialog.message.slice(0, 300) } } : {}),
    ...did,
  };
}

/** How long a wait for a download gives it to start, and to finish. */
const DOWNLOAD_START_MS = 10_000;
const DOWNLOAD_FINISH_MS = 120_000;

/** Waits for a download these steps started (or one that starts now) to finish. */
async function waitForDownload(ctx: RunContext): Promise<string> {
  const { events, pageId, since } = ctx;
  if (!events || pageId === undefined) throw new DriverError("Downloads can't be watched on this page.", "unsupported");
  const latest = (evs: PageEvent[]) => evs.filter((e): e is DownloadEvent => e.kind === "download").pop();
  const started = await events.waitFor(pageId, since, latest, DOWNLOAD_START_MS);
  if (!started) throw new DriverError("No download started. Click the link or button that downloads the file first, in the same browser_act.", "no_download");
  const ended = await events.waitFor(pageId, since, (evs) => {
    const e = evs.find((x): x is DownloadEvent => x.kind === "download" && x.id === started.id);
    return e && e.state !== "progressing" ? e : null;
  }, DOWNLOAD_FINISH_MS);
  if (!ended) {
    const now = latest(events.since(pageId, since));
    return `still downloading ${started.file} (${now?.bytes ?? 0} of ${now?.total || "?"} bytes) after ${DOWNLOAD_FINISH_MS / 1000} s`;
  }
  if (ended.state !== "completed") throw new DriverError(`The download of ${ended.file} was ${ended.state}.`, "download_failed");
  return `downloaded ${ended.file} (${ended.bytes} bytes) to ${ended.path}`;
}

async function runStep(d: Driver, s: ActStep, deps: ManagedDeps, ctx: RunContext): Promise<string | void> {
  switch (s.do) {
    case "click": {
      if (ctx.guard) {
        const info = "ref" in s
          ? await d.clickInfoOf(s.ref).catch(() => null)
          : await Promise.resolve().then(() => d.pointFromShot(s.screenshot, s.x, s.y)).then((p) => d.clickInfoAt(p.x, p.y)).catch(() => null);
        await ctx.guard.click(info, "ref" in s ? s.ref : `the spot at ${Math.round(s.x)},${Math.round(s.y)}`, () => pointFor(d, s));
      }
      const at = await pointFor(d, s, true);
      await d.mouse(at.x, at.y, { button: s.button, count: s.count });
      return "ref" in s ? `clicked ${await d.describe(s.ref).catch(() => s.ref)}` : `clicked at ${Math.round(at.x)},${Math.round(at.y)}`;
    }
    case "hover": {
      const at = await pointFor(d, s);
      await d.hover(at.x, at.y);
      return;
    }
    case "fill": {
      await notIntoSensitiveRef(d, s.ref);
      if (!(await d.refIsEditable(s.ref))) throw new DriverError(`${await d.describe(s.ref).catch(() => s.ref)} isn't something to type into. Fill a textbox; for a spreadsheet or canvas, click it and use type.`, "not_editable");
      const at = await d.pointOf(s.ref, { enabled: true });
      await d.mouse(at.x, at.y);
      await notIntoPassword(d);
      await d.clearField(s.ref);
      if (s.text) await d.insertText(s.text);
      return;
    }
    case "type": {
      if (s.ref) {
        await notIntoSensitiveRef(d, s.ref);
        const at = await d.pointOf(s.ref, { enabled: true });
        await d.mouse(at.x, at.y);
      }
      // A Tab or Enter moves the keyboard (maybe into a password field): checked again after each.
      const parts = s.text.split(/([\t\n])/).filter(Boolean);
      for (const [i, part] of parts.entries()) {
        if (part === "\n" && ctx.guard) {
          // A new line inside a message is writing; Enter in a one-line field, or at the end, may send.
          const focus = await d.focusInfo().catch(() => null);
          if (focus?.singleLine || i === parts.length - 1) await ctx.guard.key("Enter", focus);
        }
        if (part === "\t" || part === "\n") { await d.typeKeys(part); continue; }
        await notIntoPassword(d);
        await d.typeKeys(part);
      }
      return;
    }
    case "press":
      for (const k of s.keys) {
        // Any key that types, edits, selects all, copies, or cuts is refused on password/card fields.
        if (touchesFieldValue(k)) await notIntoPassword(d);
        if (ctx.guard && ENTERISH.test(k.trim())) await ctx.guard.key(k, await d.focusInfo().catch(() => null));
        await d.press(k);
      }
      return;
    case "paste": {
      if (s.ref) {
        await notIntoSensitiveRef(d, s.ref);
        const at = await d.pointOf(s.ref, { enabled: true });
        await d.mouse(at.x, at.y);
      }
      await notIntoPassword(d);
      // Through the clipboard, as a person pastes, then what was there is put back.
      await withClipboard(async () => {
        const restore = deps.clipboardFor(s.text);
        try {
          await d.press(PASTE_CHORD);
          await sleep(250);
        } finally {
          restore();
        }
      });
      return;
    }
    case "select":
      return `chose ${(await d.selectOptions(s.ref, s.values)).join(", ")}`;
    case "check": {
      if ((await d.isChecked(s.ref)) === s.checked) return "already so";
      const at = await d.pointOf(s.ref, { enabled: true });
      await d.mouse(at.x, at.y);
      // Some pages tick it a moment after the click (Google Forms, Notion's to-dos).
      for (let waited = 0; (await d.isChecked(s.ref)) !== s.checked; waited += CHECK_SETTLE_STEP_MS) {
        if (waited >= CHECK_SETTLE_MS) throw new DriverError("Clicking it didn't change it.", "unchanged");
        await sleep(CHECK_SETTLE_STEP_MS);
      }
      return;
    }
    case "scroll": {
      const at = s.ref ? await d.pointOf(s.ref) : await d.viewportCenter();
      if (s.dx || s.dy || !s.ref) await d.wheel(at.x, at.y, s.dx ?? 0, s.dy ?? (s.ref ? 0 : 600));
      return;
    }
    case "drag": {
      const from = await pointFor(d, s.from);
      const to = await pointFor(d, s.to);
      await d.drag(from, to);
      return;
    }
    case "upload": {
      const refused = s.paths.filter((p) => !deps.fileAllowed(p));
      if (refused.length) throw new DriverError(`Only files in this workdesk's folders can be given to a page; not ${refused.join(", ")}.`, "file_not_allowed");
      await d.setFiles(s.ref, s.paths);
      return `gave ${s.paths.length} file${s.paths.length === 1 ? "" : "s"}`;
    }
    case "wait":
      if (s.download) return waitForDownload(ctx);
      if (s.ms !== undefined) await sleep(s.ms);
      else return d.waitFor({ text: s.text, gone: s.gone }, 10_000);
      return;
  }
}

/** A connected tab in the person's own browser, through the extension's broker. */
export function connectedTabAdapter(execute: (bindingId: string, action: BrowserActionName, params: Record<string, unknown>) => Promise<unknown>): BrowserBackendAdapter {
  return {
    kind: "connected-tab",
    capabilities: new Set(["inspect", "navigate", "back", "forward", "reload", "click"]),
    async execute({ binding }, request) {
      if (binding.kind !== "connected-tab") throw new Error("Connected-tab adapter received an incompatible browser binding");
      if (request.action !== "read" && request.action !== "navigate" && request.action !== "back" && request.action !== "forward" && request.action !== "reload" && request.action !== "click") {
        throw new Error(`"${request.action}" isn't available in a connected browser tab yet`);
      }
      return execute(binding.tabBindingId, request.action, request.params);
    },
  };
}

/** What the window knows about a tile, asked once per action. */
export interface BrowserTileContext {
  exists: boolean;
  binding: BrowserNodeBinding | null;
  /** The guest page's webContents id; null when the tile isn't mounted. */
  webContentsId: number | null;
  /** Browser profile id this tile belongs to (for profile-scoped logins). */
  identityId?: string;
  /** Active workdesk id (for login workdesk allowlists). */
  workdeskId?: string;
  /** Whether its profile lets agents act on it now (src/browser/agentBrowserProfiles.ts). */
  permission: { allowed: true } | { allowed: false; code: string; message: string };
}

/** Who is driving a tile, for the bar on it. */
export interface DriverState {
  /** The agent changing the page now, as a terminal ref; null when none. */
  driver: string | null;
  /** Agents are kept off: the person is using it, or pressed Stop. */
  held: "user" | "stopped" | null;
  /** Steps waiting for the person to allow them, oldest first. */
  asks: BrowserAsk[];
}

export interface BrowserServiceDeps extends Partial<ManagedDeps> {
  context(cardId: string): Promise<BrowserTileContext>;
  /** A webContents by id, if it exists. */
  pageById(id: number): GuestPage | null;
  /** Feynest's own window's webContents: a tile's page must be its guest. */
  hostWebContents(): unknown;
  connected(bindingId: string, action: BrowserActionName, params: Record<string, unknown>): Promise<unknown>;
  /** Into the record (shared/capture.ts browser_action). */
  record(entry: { node: string; action: string; backend: BrowserBackendKind; by: string; ok: boolean; url?: string; error?: string; approval?: string }): void;
  /** Tells the window who is driving a tile now. */
  notify?(cardId: string, state: DriverState): void;
  /** Tells the window an entry of a tile's record of agents' actions was added or changed (shared/browser-action-log.ts). */
  actionsChanged?(entry: BrowserActionEntry): void;
  /**
   * The levels that apply to `actor` on this tile: the workdesk's, the agent's and the
   * tile's (shared/browser-permission.ts effectiveLevel decides), and the standing
   * approvals there: the workdesk's for sites, this agent's for its task. Absent: Ask for
   * big steps, nothing standing.
   */
  levels?(cardId: string, actor: string): Promise<BrowserActRules>;
  /** Keeps an approval the person gave ("for this task", "always on this site") in the window, where they can take it back. */
  keepApproval?(approval: BrowserApproval): void;
  /** The person's words for the task `actor` is working on now, if any: a risky step they go against asks. */
  taskOf?(actor: string): TaskWords | null | Promise<TaskWords | null>;
  /** How long an agent's call waits for the person's answer (shorter in tests). */
  askWaitMs?: number;
  /**
   * Keeps Feynest's window drawing at full rate a while longer: its background throttling is
   * one switch, kept by the render throttling coordinator (electron/render-throttling-coordinator.ts).
   */
  windowActive?(): void;
  /** Hold the host window awake through a complete action; release in finally. */
  holdWindowActive?(): () => void;
  /** Keeps a tile drawn while it's driven, though off screen or behind the grid; and lets it go. */
  wake?(cardId: string): Promise<void>;
  sleep?(cardId: string): Promise<void>;
  makeDriver?(page: GuestPage): Driver;
  /** Whether Feynest's window has its keyboard on this page (its focused element is this tile). */
  pageHasKeyboard?(pageId: number): Promise<boolean>;
  /** A screenshot's PNG (base64) on white, as a JPEG at most this wide: it comes at the screen's density. */
  jpegOf?(pngBase64: string, width: number, quality: number): { data: string; width: number; height: number };
  /** Encrypted logins store (Step 1). */
  loginStore?: CredentialSource & {
    listForAgent?(input: { identityId: string; pageUrl: string; workdeskId?: string }): { site: string | null; logins: AgentLoginCandidate[] };
  };
  /** Called when a person answers a browser ask after the agent's inline wait timed out. */
  onLateAskAnswered?(ask: BrowserAsk, answer: BrowserAnswer): void;
  /** Prompts Touch ID on macOS when a bank/payment or Touch-ID-only login is used. */
  promptTouchId?(reason: string): Promise<{ ok: boolean; available: boolean }>;
  /** Marks a host as "Signed in here" so automatic Chrome syncs leave the new Feynest session alone. */
  onSignedIn?(identityId: string, site: string): void;
  /** Optional Sync-from-Chrome refresh before falling back to saved logins. */
  trySyncBeforeSignIn?(identityId: string, site: string): Promise<void>;
  now?(): number;
}

export class BrowserActionError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

/**
 * Who a browser action is done for: only a terminal that proved who it is
 * (electron/terminal-credentials.ts), and only as itself. The launch token
 * alone says nothing about which terminal is asking, so a call without a
 * proven terminal is refused rather than treated as Feynest's own.
 */
export function checkBrowserCaller(caller: string | null, claimed: unknown): string {
  if (!caller) {
    throw new BrowserActionError(
      "This call didn't come with its terminal's credential, so Feynest can't tell which terminal is asking. Browser tools work from an agent's terminal in Feynest.",
      401,
      "unverified_terminal",
    );
  }
  if (typeof claimed === "string" && claimed !== `terminal:${caller}`) {
    throw new BrowserActionError("The terminal named in this call isn't the one that sent it.", 403, "caller_mismatch");
  }
  return `terminal:${caller}`;
}

/** How long an agent keeps a tile to itself after its last change. */
export const LEASE_MS = 30_000;
/** How long agents stay off after the person clicks or types on the page, or presses Stop. */
export const USER_HOLD_MS = 15_000;
export const STOP_HOLD_MS = 120_000;
/** How long an answer given after the agent stopped waiting stays for its next try. */
const ANSWER_KEPT_MS = 10 * 60_000;

/** A step waiting for the person. */
interface PendingAsk {
  ask: BrowserAsk;
  /** Same agent, tile and step: a second try waits on the same ask. */
  key: string;
  waiters: Array<{ allow: (answer: BrowserAnswer) => void; deny: (e: Error) => void }>;
}

/** How long making the picture for an ask may take before it's asked without one. */
const PREVIEW_MS = 2500;
/** The picture shown with an ask: small, it goes to the window with every change on the tile. */
const PREVIEW_WIDTH = 560;
const PREVIEW_QUALITY = 55;

/** At most MAX_PREVIEW_FIELDS, each a line the window can show. */
function fieldsOf(fields: unknown): AskField[] {
  if (!Array.isArray(fields)) return [];
  return fields
    .filter((f): f is AskField => !!f && typeof f === "object" && typeof (f as AskField).label === "string" && typeof (f as AskField).value === "string" && (f as AskField).value.length > 0)
    .slice(0, MAX_PREVIEW_FIELDS)
    .map((f) => ({ label: f.label.slice(0, 80), value: f.value.slice(0, MAX_FIELD_CHARS), ...(f.kind === "to" || f.kind === "code" ? { kind: f.kind } : {}) }));
}
/** How long a woken tile stays drawn after the last action. */
const AWAKE_MS = 10_000;

/** Whether an action changes the page. */
export function changesPage(action: string, params: Record<string, unknown>): boolean {
  if (READ_ONLY_BROWSER_ACTIONS.has(action as BrowserActionName)) return false;
  if (action === "act" && Array.isArray(params.steps)) return !(params.steps as ActStep[]).every((s) => s && isReadOnlyStep(s));
  return true;
}

export class BrowserService {
  private readonly controller = new BrowserController();
  private readonly drivers = new Map<number, Driver>();
  private readonly cardOfPage = new Map<number, string>();
  private readonly leases = new Map<string, { actor: string; since: number; until: number }>();
  private readonly holds = new Map<string, { until: number; why: "user" | "stopped" }>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly awake = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly expiry = new Map<string, ReturnType<typeof setTimeout>>();
  /** When the person last clicked or pressed a key on each tile's page. */
  private readonly personAt = new Map<string, number>();
  /** The same, by page, for a page no agent has touched yet (its tile isn't known here). */
  private readonly personAtPage = new Map<number, number>();
  private readonly watched = new Set<number>();
  /** Driven actions running on each tile now: it sleeps only once none is. */
  private readonly drawing = new Map<string, number>();
  /** Steps waiting for the person, by ask id. */
  private readonly pending = new Map<string, PendingAsk>();
  /** Answers given after the agent stopped waiting, kept for its next try of the same step. */
  private readonly answered = new Map<string, { answer: BrowserAnswer; until: number }>();
  /** Pages on which an agent ran `eval`; cleared ONLY on a genuine top-level navigation. */
  private readonly evalDirtyPages = new Set<number>();
  /** Tiles currently filling a secret: ALL agent reads and writes are refused while locked. */
  private readonly secretLocks = new Set<string>();
  private readonly secretLockEpochs = new Map<string, number>();

  private acquireSecretLock(cardId: string): void {
    this.secretLocks.add(cardId);
    this.secretLockEpochs.set(cardId, (this.secretLockEpochs.get(cardId) ?? 0) + 1);
  }
  /** In-flight read-only operations per tile so exclusive secret fills drain them first. */
  private readonly activeReads = new Map<string, Set<Promise<unknown>>>();
  private askCounter = 0;
  /** Each tile's record of what agents did on it, with pictures (electron/browser-action-log.ts). */
  readonly actions: BrowserActionRecorder;

  constructor(private readonly deps: BrowserServiceDeps) {
    this.actions = new BrowserActionRecorder({
      changed: (e) => deps.actionsChanged?.(e),
      isLocked: (cardId) => this.secretLocks.has(cardId),
      ...(deps.now ? { now: deps.now } : {}),
    });
    this.controller.register(managedAdapter({
      fileAllowed: deps.fileAllowed ?? (() => false),
      clipboardFor: deps.clipboardFor ?? (() => () => {}),
      events: deps.events ?? pageEvents,
    }));
    this.controller.register(connectedTabAdapter(deps.connected));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** A tile's page, only if it is a guest of Feynest's own window. */
  private guest(id: number | null): GuestPage | null {
    if (id === null || !Number.isInteger(id)) return null;
    const page = this.deps.pageById(id);
    if (!page || page.isDestroyed() || page.getType() !== "webview") return null;
    const host = this.deps.hostWebContents();
    return host && page.hostWebContents === host ? page : null;
  }

  private driverFor(page: GuestPage, pageId: number, cardId: string): Driver {
    this.cardOfPage.set(pageId, cardId);
    let d = this.drivers.get(pageId);
    if (d) return d;
    if (!this.deps.makeDriver && !page.debugger) throw new Error("This page can't be driven");
    if (this.deps.makeDriver) d = this.deps.makeDriver(page);
    else {
      const real = new PageDriver(page as unknown as DriverPage);
      const has = this.deps.pageHasKeyboard;
      if (has) real.keyboardHere = () => has(pageId);
      if (this.deps.jpegOf) real.jpegOf = this.deps.jpegOf;
      d = real;
    }
    this.drivers.set(pageId, d);
    this.watch(page, pageId);
    return d;
  }

  /**
   * Watches a tile's page for the person's own clicks and keys, from when it's attached
   * (main calls this), so input before any agent came is seen too. A press is the agent's
   * only if its driver sent one the page hasn't reported yet.
   */
  watch(page: GuestPage, pageId: number = page.id ?? -1): void {
    if (pageId < 0 || this.watched.has(pageId)) return;
    this.watched.add(pageId);
    page.on?.("input-event", (_e, input) => {
      if (input.type !== "mouseDown" && input.type !== "keyDown" && input.type !== "rawKeyDown") return;
      if (this.drivers.get(pageId)?.isOwnInput(input)) return;
      this.personAtPage.set(pageId, this.now());
      const card = this.cardOfPage.get(pageId);
      if (card) this.personUsed(card);
    });
    page.once?.("destroyed", () => {
      this.drivers.delete(pageId);
      this.cardOfPage.delete(pageId);
      this.personAtPage.delete(pageId);
      this.evalDirtyPages.delete(pageId);
      this.watched.delete(pageId);
    });
  }

  private state(cardId: string): DriverState {
    const now = this.now();
    const lease = this.leases.get(cardId);
    const hold = this.holds.get(cardId);
    const asks = [...this.pending.values()].filter((p) => p.ask.cardId === cardId).map((p) => p.ask);
    return { driver: lease && lease.until > now ? lease.actor : null, held: hold && hold.until > now ? hold.why : null, asks };
  }

  private tell(cardId: string): void {
    this.deps.notify?.(cardId, this.state(cardId));
  }

  /**
   * The person clicked or typed on a tile. Agents wait until they've been still for a
   * while; the bar says so when an agent is on the tile or already waiting, not on every click.
   */
  personUsed(cardId: string): void {
    this.personAt.set(cardId, this.now());
    const hold = this.holds.get(cardId);
    if (hold?.why === "stopped" && hold.until > this.now()) return;
    if (this.leases.has(cardId) || (hold && hold.until > this.now())) this.hold(cardId, "user", USER_HOLD_MS);
  }

  /** Agents off this tile for a while: the person is using it, or pressed Stop. */
  hold(cardId: string, why: "user" | "stopped", ms: number): void {
    // Stop also answers what agents were asking here: no.
    if (why === "stopped") for (const p of [...this.pending.values()]) if (p.ask.cardId === cardId) this.answer(p.ask.id, "deny");
    this.holds.set(cardId, { until: this.now() + ms, why });
    this.leases.delete(cardId);
    this.tell(cardId);
    this.schedule(cardId, ms);
  }

  /** The person let agents back on (Resume on the tile). */
  release(cardId: string): void {
    clearTimeout(this.expiry.get(cardId));
    this.expiry.delete(cardId);
    this.holds.delete(cardId);
    // Resume is the person saying "go ahead": their own clicks before it don't hold agents off.
    this.personAt.delete(cardId);
    for (const [pageId, card] of this.cardOfPage) if (card === cardId) this.personAtPage.delete(pageId);
    this.leases.delete(cardId);
    this.tell(cardId);
  }

  private schedule(cardId: string, ms: number): void {
    clearTimeout(this.expiry.get(cardId));
    const timer = setTimeout(() => {
      this.expiry.delete(cardId);
      this.tell(cardId);
    }, ms + 50);
    timer.unref?.();
    this.expiry.set(cardId, timer);
  }

  /** Whether `actor` may change the tile now; throws why not. Takes nothing. */
  private mayChange(cardId: string, actor: string): void {
    const now = this.now();
    const hold = this.holds.get(cardId);
    if (hold && hold.until > now) {
      const s = Math.ceil((hold.until - now) / 1000);
      throw hold.why === "stopped"
        ? new BrowserActionError(`The person pressed Stop on this browser: agents are kept off it for ${s} s more, or until they press Resume. Reading still works.`, 409, "stopped_by_user")
        : new BrowserActionError(`The person is using this browser: wait ${s} s and try again. Reading still works.`, 409, "user_driving");
    }
    const person = this.personAt.get(cardId);
    if (person !== undefined && now - person < USER_HOLD_MS) {
      throw new BrowserActionError(`The person is using this browser: wait ${Math.ceil((person + USER_HOLD_MS - now) / 1000)} s and try again. Reading still works.`, 409, "user_driving");
    }
    const lease = this.leases.get(cardId);
    if (lease && lease.actor !== actor && lease.until > now) {
      throw new BrowserActionError(`Another agent (${lease.actor}) is changing this page, for the last ${Math.round((now - lease.since) / 1000)} s. Reading still works; try again in a little while.`, 409, "busy");
    }
  }

  /** Whether `actor` may change the tile now; takes or renews its lease. */
  private claim(cardId: string, actor: string): void {
    this.mayChange(cardId, actor);
    const now = this.now();
    const lease = this.leases.get(cardId);
    const fresh = !lease || lease.actor !== actor || lease.until <= now;
    this.leases.set(cardId, { actor, since: fresh ? now : lease!.since, until: now + LEASE_MS });
    if (fresh) this.tell(cardId);
    this.schedule(cardId, LEASE_MS);
  }

  /** One change at a time on a tile, in the order asked. */
  private serial<T>(cardId: string, run: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(cardId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(run);
    this.queues.set(cardId, next.catch(() => {}));
    return next;
  }

  /**
   * Keeps a tile drawn while it's driven: a hidden one drops input and gives no picture.
   * Off screen or behind the grid, the window places it where it still draws; with Feynest's
   * window covered or in the background, Chromium stops drawing the whole window, so its
   * background throttling is off for as long as a tile is kept awake.
   */
  private async keepAwake(cardId: string, driver: Driver, page: GuestPage): Promise<void> {
    // Awake until every action on it is over; the countdown to sleep starts then (restAfter).
    this.drawing.set(cardId, (this.drawing.get(cardId) ?? 0) + 1);
    clearTimeout(this.awake.get(cardId));
    this.awake.set(cardId, undefined as unknown as ReturnType<typeof setTimeout>);
    this.deps.windowActive?.();
    setThrottling(page, false);
    if (await driver.drawable()) return;
    if (!this.deps.wake) throw new DriverError("The browser tile isn't on screen, so its page can't be driven. Ask the person to show it.", "hidden");
    await this.deps.wake(cardId);
    for (let i = 0; i < 12; i++) {
      if (await driver.drawable()) return;
      await sleep(150);
    }
    throw new DriverError("The browser tile isn't on screen and couldn't be brought back. Ask the person to show it.", "hidden");
  }

  /** After a driven action: the tile stays drawn a little longer, then goes back. */
  private restAfter(cardId: string, page: GuestPage): void {
    const left = (this.drawing.get(cardId) ?? 1) - 1;
    this.deps.windowActive?.();
    if (left > 0) { this.drawing.set(cardId, left); return; }
    this.drawing.delete(cardId);
    clearTimeout(this.awake.get(cardId));
    this.awake.set(cardId, setTimeout(() => {
      this.awake.delete(cardId);
      setThrottling(page, true);
      void this.deps.sleep?.(cardId);
    }, AWAKE_MS));
  }

  /**
   * Asks the person whether `actor` may do a step on a tile, and waits a while for the
   * answer: on the tile and in Needs you, and only this agent waits. An answer given after
   * it stopped waiting is kept for its next try of the same step.
   */
  private async askPerson(cardId: string, actor: string, level: BrowserLevel, risk: Risk | null, what: string, url: string, steps?: string[], preview?: () => Promise<AskPreview | undefined>, mismatch?: string | null, forceOnceOnly = false, workdeskId?: string): Promise<BrowserAnswer> {
    const key = `${actor}|${cardId}|${risk?.kind ?? "change"}|${what}`;
    const kept = this.answered.get(key);
    if (kept && kept.until > this.now()) {
      this.answered.delete(key);
      this.deps.record({ node: `browser:${cardId}`, action: "ask", backend: "managed", by: actor, ok: kept.answer !== "deny", error: kept.answer === "deny" ? `not allowed: ${what}` : undefined });
      if (kept.answer === "deny") throw new DriverError(`The person didn't allow this: ${what}. Don't try it again unless they ask you to.`, "not_allowed");
      return kept.answer;
    }
    let p = [...this.pending.values()].find((x) => x.key === key);
    if (!p) {
      // What will happen, made only when it's really asked: the picture takes a moment.
      const shown = preview ? await within(preview(), PREVIEW_MS) : undefined;
      // Another try of the same step may have asked meanwhile.
      p = [...this.pending.values()].find((x) => x.key === key);
      if (!p) {
        const kind = risk?.kind ?? null;
        const ask: BrowserAsk = {
          id: `ask-${Date.now().toString(36)}-${++this.askCounter}`, cardId, ...(workdeskId ? { workdeskId } : {}), actor, level, kind, what,
          ...(steps && steps.length > 1 ? { steps: steps.slice(0, 20) } : {}),
          url, at: this.now(), answers: answersFor({ kind, url, ...(mismatch ? { mismatch } : {}), ...(forceOnceOnly ? { forceOnceOnly: true } : {}) }),
          ...(shown && (shown.fields?.length || shown.shot) ? { preview: shown } : {}),
          ...(mismatch ? { mismatch } : {}),
        };
        p = { ask, key, waiters: [] };
        this.pending.set(ask.id, p);
        this.tell(cardId);
      }
    }
    const mine = p;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<BrowserAnswer>((allow, deny) => {
        const waiter = { allow, deny };
        mine.waiters.push(waiter);
        timer = setTimeout(() => {
          mine.waiters = mine.waiters.filter((w) => w !== waiter);
          deny(new DriverError(
            `Waiting for the person to allow this: ${what}. It's shown on the browser tile and in Needs you. The steps before it ran; this one and any after it didn't. Do something else, or call browser_act again with this step and the rest in a minute: once they've answered it goes ahead (or is refused) at once.`,
            "awaiting_approval",
          ));
        }, this.deps.askWaitMs ?? ASK_WAIT_MS);
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The person's answer to an ask (on the tile, or in Needs you). False if it's gone, or
   * the answer isn't one it offered (paying is only ever allowed once). "task" and "site"
   * also go to the window to keep, as standing approvals the person can take back.
   */
  answer(askId: string, answer: BrowserAnswer): boolean {
    const p = this.pending.get(askId);
    if (!p || !p.ask.answers.includes(answer)) return false;
    this.pending.delete(askId);
    const { ask } = p;
    const standing = approvalFrom(ask, answer, this.now(), `appr-${Date.now().toString(36)}-${++this.askCounter}`);
    if (standing) this.deps.keepApproval?.(standing);
    if (answer !== "deny") {
      // Explicitly allowing hands the tile back to the agent so clicking Allow
      // on the tile or interacting right before approving never triggers user_driving.
      this.personAt.delete(ask.cardId);
      if (this.holds.get(ask.cardId)?.why === "user") {
        this.holds.delete(ask.cardId);
      }
    }
    this.deps.record({ node: `browser:${ask.cardId}`, action: "ask", backend: "managed", by: ask.actor, ok: answer !== "deny", ...(answer === "deny" ? { error: `not allowed: ${ask.what}` } : {}) });
    this.actions.asked(ask, answer);
    if (p.waiters.length) {
      for (const w of p.waiters) {
        if (answer === "deny") w.deny(new DriverError(`The person didn't allow this: ${ask.what}. Don't try it again unless they ask you to.`, "not_allowed"));
        else w.allow(answer);
      }
    } else {
      this.answered.set(p.key, { answer, until: this.now() + ANSWER_KEPT_MS });
      this.deps.onLateAskAnswered?.(ask, answer);
    }
    this.tell(ask.cardId);
    return true;
  }

  /** Everything agents are asking now, on every tile. */
  pendingAsks(): BrowserAsk[] {
    return [...this.pending.values()].map((p) => p.ask);
  }

  /** The guard for one action of `actor` on a tile, at its level there. */
  private async guardFor(cardId: string, actor: string, page: GuestPage | null, driver?: () => Driver, workdeskId?: string): Promise<StepGuard> {
    let settings: BrowserActRules = {};
    try {
      settings = (await this.deps.levels?.(cardId, actor)) ?? {};
    } catch {
      // The window didn't answer: the default level, never a freer one, and nothing standing.
    }
    let task: TaskWords | null = null;
    try {
      task = (await this.deps.taskOf?.(actor)) ?? null;
    } catch {
      // No task known: nothing to check a step against, and the level still applies.
    }
    // The level at a page: its site's rule (or a bank's Look only) takes the workdesk's place.
    const at = (here: string) => {
      const site = siteRuleFor(settings.siteRules, here);
      return { level: effectiveLevel({ ...settings, site: site?.rule.level ?? null }), allows: site?.rule.allow };
    };
    // Standing approvals, and those given during this action: the rest of its steps use them.
    const approvals: BrowserApproval[] = Array.isArray(settings.approvals) ? [...settings.approvals] : [];
    const url = () => { try { return page?.getURL() ?? ""; } catch { return ""; } };
    // What will happen: what goes with the step, and (for a click or a key, whose tile is
    // drawn) the page with where it lands.
    const preview = (fields: AskField[] | undefined, picture: boolean, point?: () => Promise<{ x: number; y: number }>) => async (): Promise<AskPreview | undefined> => {
      const out: AskPreview = {};
      const f = fieldsOf(fields);
      if (f.length) out.fields = f;
      if (driver && picture) {
        const d = driver();
        const at = point ? await within(point(), PREVIEW_MS) : undefined;
        const shot = await within(d.screenshot({ maxWidth: PREVIEW_WIDTH, quality: PREVIEW_QUALITY, remember: false }), PREVIEW_MS);
        if (shot) out.shot = { data: shot.data, width: shot.width, height: shot.height, ...(at ? { mark: { x: Math.round(at.x * shot.scale), y: Math.round(at.y * shot.scale) } } : {}) };
      }
      return out;
    };
    // At Look only and Ask for every step, the batch (or the one change) is the unit asked about.
    let approved = false;
    const decide = async (risk: Risk | null, what: string, steps?: string[], show?: () => Promise<AskPreview | undefined>) => {
      const here = url();
      const { level, allows } = at(here);
      // A risky step the agent's task goes against asks at every level, and nothing standing answers it.
      const mismatch = risk ? taskConflict(risk.kind, task) : null;
      if (!mismatch && approved && (level === "look" || level === "every")) return;
      if (!mismatch && !asks(level, risk, allows)) return;
      // A yes the person gave before, for this agent's task or for this site: not asked again.
      // Only for a risky step: at Look only and Ask for every step, each change is asked about.
      const standing = risk && !mismatch && (level === "big" || level === "full") ? standingApproval(approvals, actor, here, risk.kind, this.now()) : null;
      if (standing) {
        this.deps.record({ node: `browser:${cardId}`, action: "ask", backend: "managed", by: actor, ok: true, url: here, approval: `${standing.scope}:${standing.id}` });
        return;
      }
      const answer = await this.askPerson(cardId, actor, level, risk, what, here, steps, show, mismatch, false, workdeskId);
      const given = approvalFrom({ actor, kind: risk?.kind ?? null, url: here, what }, answer, this.now(), "this-action");
      if (given) approvals.push(given);
      approved = true;
    };
    return {
      level: at(url()).level,
      click: (info, fallback, point) => {
        const risk = info ? clickRisk(info) : null;
        return decide(risk, risk ? `Click "${risk.label}"` : `Click ${info?.name ? `"${info.name}"` : fallback}`, undefined, preview(info?.fields, true, point));
      },
      key: (chord, focus) => {
        const risk = keyRisk(chord, focus);
        return decide(risk, risk ? `Press ${risk.label}` : `Press ${chord}`, undefined, preview(focus?.fields, true));
      },
      change: (what, risk, steps, fields) => decide(risk, what, steps, preview(fields, false)),
    };
  }

  /**
   * Does `action` on tile `cardId` for `actor` (a terminal ref, or "user" for
   * the person's own Send on a wire). The caller has already checked the actor
   * may: for a terminal, that it proved who it is and is wired to this tile.
   */
  async drive(cardId: string, action: string, params: Record<string, unknown>, actor: string): Promise<unknown> {
    if (actor !== "user" && this.secretLocks.has(cardId)) {
      throw new BrowserActionError("A password is being filled on this browser tile. Wait until sign-in finishes.", 409, "secret_fill_in_progress");
    }
    let ctx = await this.deps.context(cardId);
    if (!ctx.exists || !ctx.binding) throw new BrowserActionError(`Browser card not found: ${cardId}`, 404, "not_found");
    const node = `browser:${cardId}`;
    const url = typeof params.url === "string" ? params.url : undefined;
    // Re-checked on every action: revoking a profile stops a task already running.
    if (!ctx.permission.allowed) {
      const message = `${ctx.permission.code}: ${ctx.permission.message}`;
      this.deps.record({ node, action, backend: ctx.binding.kind, by: actor, ok: false, error: message });
      throw new BrowserActionError(message, 403, ctx.permission.code);
    }
    // If the managed tile is currently discarded or waiting for staggered mount,
    // wake it and wait briefly for its guest webContents to register before acting.
    if (ctx.binding.kind === "managed" && ctx.webContentsId === null && this.deps.wake) {
      await this.deps.wake(cardId).catch(() => {});
      for (let i = 0; i < 30; i += 1) {
        await sleep(150);
        const refreshed = await this.deps.context(cardId);
        if (!refreshed.exists || !refreshed.binding) {
          throw new BrowserActionError(`Browser card not found: ${cardId}`, 404, "not_found");
        }
        ctx = refreshed;
        if (ctx.webContentsId !== null && this.guest(ctx.webContentsId)) break;
      }
    }
    const writes = changesPage(action, params);
    // The person's input on this page before any agent drove it counts too. Which tile the
    // page is, known from here on (so Resume clears it, even if this action is refused).
    if (ctx.webContentsId !== null) {
      this.cardOfPage.set(ctx.webContentsId, cardId);
      const before = this.personAtPage.get(ctx.webContentsId);
      if (before !== undefined && before > (this.personAt.get(cardId) ?? 0)) this.personAt.set(cardId, before);
    }
    if (writes && actor !== "user") this.claim(cardId, actor);
    const binding = ctx.binding;
    if (!binding) throw new BrowserActionError(`Browser card not found: ${cardId}`, 404, "not_found");
    const page = binding.kind === "managed" ? this.guest(ctx.webContentsId) : null;
    const pageId = ctx.webContentsId;
    const target: BrowserTarget = {
      binding,
      page,
      ...(page && pageId !== null ? { driver: () => this.driverFor(page, pageId, cardId) } : {}),
    };
    // The person's own Send on a wire never asks; agents' changes do, at their level here.
    if (writes && actor !== "user" && binding.kind === "managed") target.guard = await this.guardFor(cardId, actor, page, target.driver, ctx.workdeskId);
    const run = async () => {
      if (actor !== "user" && this.secretLocks.has(cardId)) {
        throw new BrowserActionError("A password is being filled on this browser tile. Wait until sign-in finishes.", 409, "secret_fill_in_progress");
      }
      if (writes && actor !== "user") {
        // Its turn may come after the person pressed Stop, or took the profile's permission
        // away, while it waited behind another action: asked again now.
        const now = await this.deps.context(cardId);
        if (!now.exists || !now.permission.allowed) {
          const message = now.exists && !now.permission.allowed ? `${now.permission.code}: ${now.permission.message}` : `Browser card not found: ${cardId}`;
          this.deps.record({ node, action, backend: binding.kind, by: actor, ok: false, error: message });
          throw new BrowserActionError(message, now.exists ? 403 : 404, now.exists && !now.permission.allowed ? now.permission.code : "not_found");
        }
        this.claim(cardId, actor);
      }
      const needsDrawing = binding.kind === "managed" && page && pageId !== null && (writes || action === "screenshot") && (action === "act" || action === "screenshot" || (action === "click" && typeof params.ref === "string"));
      const driver = page && pageId !== null ? this.driverFor(page, pageId, cardId) : null;
      // Into the tile's record: an agent's change, with the page before and after (electron/browser-action-log.ts).
      const entry = writes && actor !== "user" && page ? this.actions.start(cardId, actor, action, [actionLine(action, params)], urlOf(page)) : null;
      const releaseWindow = needsDrawing ? this.deps.holdWindowActive?.() : undefined;
      try {
        if (needsDrawing) {
          try {
            await this.keepAwake(cardId, driver!, page!);
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            this.deps.record({ node, action, backend: binding.kind, by: actor, ok: false, error: message });
            const code = e instanceof DriverError ? e.code : "hidden";
            if (entry) this.actions.end(entry, cardId, { ok: false, error: message, reason: code }, null, { drawn: false, settle: false });
            throw new BrowserActionError(message, 409, code);
          }
        }
        if (entry) {
          // With a dialog open the page can't be pictured: none, and no wait for one.
          await this.actions.before(entry, cardId, driver?.dialog ? null : driver, !!needsDrawing);
          // A batch named step by step while its refs still mean what they did.
          if (action === "act" && driver && Array.isArray(params.steps)) {
            const steps = (params.steps as ActStep[]).slice(0, MAX_STEPS);
            this.actions.describe(entry, (await within(Promise.all(steps.map((s) => stepLine(driver, s))), 1000)) ?? []);
          }
        }
        // Stop, the person's hands, or another agent's lease stop it between any two input events.
        // Only a change sets it, and only its own is taken away after: a read at the same time
        // leaves it be.
        const check = driver && writes && actor !== "user" ? () => this.mayChange(cardId, actor) : null;
        if (check) driver!.checkpoint = check;
        if (action === "eval" && actor !== "user" && pageId !== null) {
          this.evalDirtyPages.add(pageId);
        }
        if (actor !== "user" && this.secretLocks.has(cardId)) {
          throw new BrowserActionError("A password is being filled on this browser tile. Wait until sign-in finishes.", 409, "secret_fill_in_progress");
        }
        let done: BrowserActionResult | null = null;
        try {
          done = await this.controller.execute(target, action, params);
          return done;
        } finally {
          if (check && driver!.checkpoint === check) driver!.checkpoint = null;
          if (entry) {
            // A batch that stopped at a step is answered, not thrown: that step's error is the record's.
            const stopped = done?.ok && action === "act" ? (done.data as { ok?: boolean; steps?: Array<{ ok: boolean; error?: string; reason?: string }> }) : null;
            const step = stopped && stopped.ok === false ? stopped.steps?.find((x) => !x.ok) : null;
            const failed = done && !done.ok ? (done.error as { message: string; reason?: string }) : step ? { message: step.error ?? "A step failed.", reason: step.reason } : null;
            this.actions.end(entry, cardId, {
              ok: !!done?.ok && !failed,
              ...(failed ? { error: failed.message, ...(failed.reason ? { reason: failed.reason } : {}) } : !done ? { error: "It stopped before it finished." } : {}),
              urlAfter: urlOf(page!),
            }, driver, { drawn: false, settle: action !== "act" && action !== "navigate" });
          }
        }
      } finally {
        try {
          if (needsDrawing) this.restAfter(cardId, page!);
        } finally {
          releaseWindow?.();
        }
      }
    };
    let result: BrowserActionResult;
    if (writes) {
      result = await this.serial(cardId, run);
    } else {
      const readPromise = run();
      let set = this.activeReads.get(cardId);
      if (!set) {
        set = new Set();
        this.activeReads.set(cardId, set);
      }
      set.add(readPromise);
      try {
        result = await readPromise;
      } finally {
        set.delete(readPromise);
        if (set.size === 0) this.activeReads.delete(cardId);
      }
    }
    this.deps.record({ node, action, backend: result.backend, by: actor, ok: result.ok, ...(url ? { url } : {}), ...(!result.ok ? { error: result.error.message } : {}) });
    if (!result.ok) {
      const reason = (result.error as { reason?: string }).reason;
      const status = result.error.code === "invalid_request" || result.error.code === "capability_missing" ? 400 : reason === "not_allowed" ? 403 : reason === "awaiting_approval" || reason === "dialog_open" || reason === "hidden" ? 409 : reason === "stale" || reason === "covered" || reason === "timeout" ? 422 : 500;
      throw new BrowserActionError(`${result.error.code}: ${result.error.message}`, status, reason ?? result.error.code);
    }
    return result.data;
  }

  /** Who drives each tile now: what browser_list says. */
  driverOf(cardId: string): DriverState {
    return this.state(cardId);
  }

  /** A tile's page for the person's own use of it; null for a connected tab, or one that isn't open. */
  async pageOfCard(cardId: string): Promise<GuestPage | null> {
    const ctx = await this.deps.context(cardId);
    return ctx.exists && ctx.binding?.kind === "managed" ? this.guest(ctx.webContentsId) : null;
  }

  cardIdOfPage(pageId: number): string | null {
    return this.cardOfPage.get(pageId) ?? null;
  }

  isSecretLockedForPage(pageId: number): boolean {
    const cardId = this.cardOfPage.get(pageId);
    return cardId ? this.secretLocks.has(cardId) : false;
  }

  isSecretLocked(cardId: string): boolean {
    return this.secretLocks.has(cardId);
  }

  hasAnySecretLock(): boolean {
    return this.secretLocks.size > 0;
  }

  getGlobalSecretLockEpoch(): number {
    let total = 0;
    for (const v of this.secretLockEpochs.values()) total += v;
    return total;
  }

  getSecretLockEpoch(cardId: string): number {
    return this.secretLockEpochs.get(cardId) ?? 0;
  }

  isDriven(cardId: string): boolean {
    return this.state(cardId).driver !== null || (this.activeReads.get(cardId)?.size ?? 0) > 0;
  }

  /** Called by Electron main ONLY on a genuine top-level `did-navigate`. */
  markPageNavigated(pageId: number): void {
    this.evalDirtyPages.delete(pageId);
  }

  /** True when `input` was synthesized by Feynest's own PageDriver (not the person). */
  isOwnInputForPage(pageId: number, input: ReportedInput): boolean {
    return this.drivers.get(pageId)?.isOwnInput(input) ?? false;
  }

  /** Waits for any in-flight agent reads and post-action screenshots on `cardId` to finish. */
  private async drainReadersAndPictures(cardId: string): Promise<void> {
    const reads = this.activeReads.get(cardId);
    if (reads && reads.size > 0) {
      await within(Promise.allSettled([...reads]), 4000);
    }
    await within(this.actions.settled(cardId), 2500);
  }

  /**
   * Returns saved logins matching the tile's current exact HTTPS/localhost page
   * when a visible password field is present (for the person's one-click autofill bar).
   */
  async matchesForPage(cardId: string): Promise<{
    site: string;
    identityId: string;
    anchorRect?: {
      x: number;
      y: number;
      width: number;
      height: number;
      viewportWidth: number;
      viewportHeight: number;
    };
    logins: Array<{ id: string; username: string; label?: string }>;
  } | null> {
    if (this.secretLocks.has(cardId) || !this.deps.loginStore) return null;
    const ctx = await this.deps.context(cardId).catch(() => null);
    if (!ctx || !ctx.exists || !ctx.binding || ctx.binding.kind !== "managed") return null;
    const page = this.guest(ctx.webContentsId);
    const pageId = ctx.webContentsId;
    if (!page || pageId === null) return null;
    const origin = extractExactOriginSite(urlOf(page) ?? "");
    if (!origin || isChromeManagedSignInHost(origin.site)) return null;
    const identityId = ctx.identityId ?? ctx.binding.identityId;
    const matches = this.deps.loginStore.list({ identityId, site: origin.site });
    if (matches.length === 0) return null;
    const driver = this.driverFor(page, pageId, cardId);
    let anchorRect:
      | { x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number }
      | undefined;
    if (driver.findLoginForm) {
      const form = await driver.findLoginForm().catch(() => null);
      if (!form?.hasPassword) return null;
      anchorRect = form.anchorRect;
    } else if (driver.hasVisiblePasswordField) {
      const hasPw = await driver.hasVisiblePasswordField().catch(() => false);
      if (!hasPw) return null;
    } else {
      return null;
    }
    return {
      site: origin.site,
      identityId,
      ...(anchorRect ? { anchorRect } : {}),
      logins: matches.map((m) => ({ id: m.id, username: m.username, ...(m.label ? { label: m.label } : {}) })),
    };
  }

  /**
   * Lists saved logins matching the tile's current exact HTTPS (or localhost)
   * site, profile, and workdesk. Returns only metadata, never passwords.
   */
  async listLogins(cardId: string, actor: string): Promise<{ site: string | null; logins: AgentLoginCandidate[] }> {
    if (actor !== "user" && this.secretLocks.has(cardId)) {
      throw new BrowserActionError("A password is being filled on this browser tile. Wait until sign-in finishes.", 409, "secret_fill_in_progress");
    }
    const ctx = await this.deps.context(cardId);
    if (!ctx.exists || !ctx.binding) throw new BrowserActionError(`Browser card not found: ${cardId}`, 404, "not_found");
    if (!ctx.permission.allowed) {
      throw new BrowserActionError(`${ctx.permission.code}: ${ctx.permission.message}`, 403, ctx.permission.code);
    }
    if (ctx.binding.kind !== "managed") return { site: null, logins: [] };
    const page = this.guest(ctx.webContentsId);
    if (!page || !this.deps.loginStore) return { site: null, logins: [] };
    const identityId = ctx.identityId ?? ctx.binding.identityId;
    const pageUrl = urlOf(page) ?? "";
    if (this.deps.loginStore.listForAgent) {
      return this.deps.loginStore.listForAgent({ identityId, pageUrl, ...(ctx.workdeskId ? { workdeskId: ctx.workdeskId } : {}) });
    }
    const origin = extractExactOriginSite(pageUrl);
    if (!origin) return { site: null, logins: [] };
    const matches = this.deps.loginStore.list({ identityId, site: origin.site, ...(ctx.workdeskId ? { workdeskId: ctx.workdeskId } : {}) });
    return {
      site: origin.site,
      logins: matches.map((m) => ({ id: m.id, site: m.site, username: m.username, ...(m.label ? { label: m.label } : {}) })),
    };
  }

  /**
   * Blind main-process sign-in for an agent.
   *
   * Security guarantees (docs/architecture/logins-and-keys.md):
   * - Exact host + HTTPS (or localhost) verified on BOTH top-level page and
   *   the password input's real CDP frame URL, re-checked right before typing.
   * - If an agent previously ran `eval` on this page, reloads before filling so
   *   a planted script cannot intercept the password.
   * - Locks out ALL agent reads, snapshots, screenshots, and scripts while the
   *   password is on the page; clears the field before releasing the lock on failure.
   * - Bank/payment sites and `always_touch_id` logins ask every time and require Touch ID.
   * - Password never appears in tool output, logs, action records, or errors.
   */
  async signIn(
    cardId: string,
    actor: string,
    opts: { loginId?: string; username?: string } = {},
  ): Promise<SignInOutcome> {
    if (actor !== "user" && this.secretLocks.has(cardId)) {
      return { status: "failed", reason: "secret_fill_in_progress", message: "Another sign-in is already running on this browser tile." };
    }
    let ctx = await this.deps.context(cardId);
    if (!ctx.exists || !ctx.binding) throw new BrowserActionError(`Browser card not found: ${cardId}`, 404, "not_found");
    if (!ctx.permission.allowed) {
      const message = `${ctx.permission.code}: ${ctx.permission.message}`;
      this.deps.record({ node: `browser:${cardId}`, action: "sign_in", backend: ctx.binding.kind, by: actor, ok: false, error: message });
      throw new BrowserActionError(message, 403, ctx.permission.code);
    }
    if (ctx.binding.kind !== "managed") {
      return { status: "failed", reason: "unsupported_backend", message: "Blind sign-in is only supported in Feynest managed browser tiles." };
    }
    if (!this.deps.loginStore) {
      return { status: "failed", reason: "store_unavailable", message: "Saved logins are not available in this session." };
    }
    if (ctx.webContentsId === null && this.deps.wake) {
      await this.deps.wake(cardId).catch(() => {});
      for (let i = 0; i < 20; i += 1) {
        await sleep(150);
        const refreshed = await this.deps.context(cardId);
        if (!refreshed.exists || !refreshed.binding) throw new BrowserActionError(`Browser card not found: ${cardId}`, 404, "not_found");
        ctx = refreshed;
        if (ctx.webContentsId !== null && this.guest(ctx.webContentsId)) break;
      }
    }
    const page = this.guest(ctx.webContentsId);
    const pageId = ctx.webContentsId;
    if (!page || pageId === null || !ctx.binding || ctx.binding.kind !== "managed") {
      return { status: "failed", reason: "page_not_mounted", message: "The browser tile is not open right now." };
    }
    if (actor !== "user") this.claim(cardId, actor);
    const identityId = ctx.identityId ?? ctx.binding.identityId;
    const workdeskId = ctx.workdeskId;

    return this.serial(cardId, async () => {
      if (actor !== "user") this.claim(cardId, actor);
      const topUrl = urlOf(page) ?? "";
      const origin = extractExactOriginSite(topUrl);
      if (!origin) {
        return { status: "failed", reason: "insecure_origin", message: "Feynest only signs in on HTTPS pages (or localhost)." };
      }
      if (isChromeManagedSignInHost(origin.site)) {
        return {
          status: "needs_you",
          reason: "chrome_managed_signin",
          site: origin.site,
          message: "Google, Microsoft, Apple, and Yahoo sign-ins use Sync from Chrome rather than embedded password fill.",
        };
      }

      const driver = this.driverFor(page, pageId, cardId);
      if (!driver.findLoginForm || !driver.getFrameUrl || !driver.focusLoginField || !driver.clearAllLoginPasswords || !driver.submitLoginForm || !driver.hasVisiblePasswordField) {
        return { status: "failed", reason: "driver_unsupported", site: origin.site, message: "This browser driver does not support blind sign-in." };
      }

      // Sync-first order (docs/architecture/logins-and-keys.md):
      // 1. Existing session; 2. Sync from Chrome once if available; 3. Saved login; 4. Ask person.
      let form = await driver.findLoginForm();
      if (!form) {
        return { status: "signed_in", reason: "already_signed_in", site: origin.site };
      }
      if (!form.hasPassword) {
        if (form.hasChallenge) {
          return { status: "needs_you", reason: "challenge", site: origin.site, message: "This page asks for a captcha, 2FA code, or passkey." };
        }
        return { status: "signed_in", reason: "already_signed_in", site: origin.site };
      }
      if (this.deps.trySyncBeforeSignIn) {
        await this.deps.trySyncBeforeSignIn(identityId, origin.site).catch(() => {});
        const afterSync = await driver.findLoginForm().catch(() => null);
        if (!afterSync?.hasPassword && !afterSync?.hasChallenge) {
          return { status: "signed_in", reason: "synced_session", site: origin.site };
        }
        if (afterSync) form = afterSync;
      }

      const candidates = this.deps.loginStore!.list({
        identityId,
        site: origin.site,
        ...(workdeskId ? { workdeskId } : {}),
      });
      let summary = opts.loginId
        ? candidates.find((c) => c.id === opts.loginId) ?? null
        : opts.username
          ? candidates.find((c) => c.username.toLowerCase() === opts.username!.trim().toLowerCase()) ?? null
          : candidates.length === 1
            ? candidates[0]
            : null;

      if (!summary) {
        if (candidates.length > 1 && !opts.loginId && !opts.username) {
          return {
            status: "needs_you",
            reason: "multiple_logins",
            site: origin.site,
            message: `Multiple saved logins match ${origin.site}. Call browser_list_logins and pass loginId.`,
          };
        }
        return {
          status: "needs_you",
          reason: "no_saved_login",
          site: origin.site,
          message: `No saved login matches ${origin.site} in this browser profile. Ask the person to sign in directly or save one in Settings -> Browser.`,
        };
      }

      if (form.passwordCount >= 2) {
        return { status: "failed", reason: "password_change_or_signup", site: origin.site, message: "Refused: this looks like a sign-up or password-change form, not a sign-in form." };
      }
      const frameOrigin = extractExactOriginSite(form.frameUrl);
      if (!frameOrigin || frameOrigin.site !== summary.site) {
        this.deps.record({ node: `browser:${cardId}`, action: "sign_in", backend: "managed", by: actor, ok: false, url: topUrl, error: "wrong_frame" });
        return { status: "failed", reason: "wrong_frame", site: origin.site, message: "Refused: the password field belongs to a different origin than this site." };
      }
      if (form.formAction) {
        const actionOrigin = extractExactOriginSite(form.formAction);
        if (!actionOrigin || actionOrigin.site !== summary.site) {
          this.deps.record({ node: `browser:${cardId}`, action: "sign_in", backend: "managed", by: actor, ok: false, url: topUrl, error: "wrong_form_action" });
          return { status: "failed", reason: "wrong_frame", site: origin.site, message: "Refused: the login form submits to a different origin than this site." };
        }
      }

      // Approval check: ordinary sites may use standing approval (except non-default ports or task conflicts);
      // banks/payment sites and always_touch_id ask every time + Touch ID (fail-closed).
      const needsTouchId = summary.effectivePolicy === "always_touch_id" || summary.moneySite;
      if (actor !== "user") {
        let settings: BrowserActRules = {};
        try {
          settings = (await this.deps.levels?.(cardId, actor)) ?? {};
        } catch {
          // Default to asking.
        }
        let task: TaskWords | null = null;
        try {
          task = (await this.deps.taskOf?.(actor)) ?? null;
        } catch {
          // Ignore task lookup failures.
        }
        const mismatch = taskConflict("sign_in", task);
        const siteRule = siteRuleFor(settings.siteRules, topUrl);
        const level = effectiveLevel({ ...settings, site: siteRule?.rule.level ?? null });
        const approvals = Array.isArray(settings.approvals) ? settings.approvals : [];
        const hasExplicitPort = summary.site.includes(":");
        const forceOnceOnly = needsTouchId || hasExplicitPort || Boolean(mismatch);
        const standing = !forceOnceOnly ? standingApproval(approvals, actor, topUrl, "sign_in", this.now()) : null;
        if (!standing) {
          const what = `Sign in to ${summary.site} as ${summary.username}`;
          try {
            await this.askPerson(
              cardId,
              actor,
              level,
              { kind: "sign_in", label: what },
              what,
              topUrl,
              undefined,
              undefined,
              mismatch,
              forceOnceOnly,
              workdeskId,
            );
          } catch (e) {
            const code = e instanceof DriverError ? e.code : "not_allowed";
            if (code === "awaiting_approval") {
              return { status: "needs_you", reason: "awaiting_approval", site: summary.site, username: summary.username, message: "Waiting for the person to allow sign-in on the browser tile or in Needs you." };
            }
            this.deps.record({ node: `browser:${cardId}`, action: "sign_in", backend: "managed", by: actor, ok: false, url: topUrl, error: "declined" });
            return { status: "declined", reason: "not_allowed", site: summary.site, username: summary.username, message: "The person declined this sign-in." };
          }
        }
        if (needsTouchId) {
          if (!this.deps.promptTouchId) {
            this.deps.record({ node: `browser:${cardId}`, action: "sign_in", backend: "managed", by: actor, ok: false, url: topUrl, error: "touch_id_unavailable" });
            return { status: "declined", reason: "touch_id_unavailable", site: summary.site, username: summary.username, message: "Biometric or system authentication is unavailable for this protected site." };
          }
          const auth = await this.deps.promptTouchId(`allow sign-in to ${summary.site} as ${summary.username}`);
          if (!auth.ok) {
            this.deps.record({ node: `browser:${cardId}`, action: "sign_in", backend: "managed", by: actor, ok: false, url: topUrl, error: "touch_id_cancelled" });
            return { status: "declined", reason: "touch_id_cancelled", site: summary.site, username: summary.username, message: "Authentication was cancelled." };
          }
        }
      }

      // Planted script defence: if an agent ran `eval` on this page, reload cleanly before typing!
      // Cleared ONLY when Electron emits genuine `did-navigate` (or generation advances after our reload).
      if (this.evalDirtyPages.has(pageId)) {
        const beforeGen = driver.generation ?? 0;
        page.reload();
        let reloaded = false;
        for (let i = 0; i < 30; i += 1) {
          await sleep(200);
          if (!this.evalDirtyPages.has(pageId) || (driver.generation ?? 0) > beforeGen) {
            this.evalDirtyPages.delete(pageId);
            reloaded = true;
            break;
          }
        }
        if (!reloaded) {
          return { status: "failed", reason: "planted_script_reload_failed", site: summary.site, message: "Refused: a script ran on this page earlier and it did not finish reloading cleanly." };
        }
        for (let i = 0; i < 15; i += 1) {
          form = await driver.findLoginForm();
          if (form?.hasPassword) break;
          await sleep(200);
        }
        if (!form?.hasPassword) {
          return { status: "failed", reason: "form_missing_after_reload", site: summary.site, message: "The login form did not reappear after reloading the page." };
        }
      }

      // Lock out ALL agent reads/screenshots/evals/acts AND drain any in-flight reads/pictures first.
      this.acquireSecretLock(cardId);
      const releaseWindow = this.deps.holdWindowActive?.();
      const entry = actor !== "user" ? this.actions.start(cardId, actor, "sign_in", [`Sign in to ${summary.site} as ${summary.username}`], urlOf(page)) : null;
      let outcome: SignInOutcome = { status: "failed", reason: "unexpected", site: summary.site, username: summary.username };
      const clearOrReload = async () => {
        try {
          await driver.clearAllLoginPasswords!();
        } catch {
          try { page.reload(); } catch {}
        }
      };
      try {
        await this.drainReadersAndPictures(cardId);
        await this.keepAwake(cardId, driver, page);
        page.focus?.();

        // Final origin + frame + formAction verification right before typing.
        const nowTop = extractExactOriginSite(urlOf(page) ?? "");
        const nowFrameUrl = await driver.getFrameUrl(form.frameId);
        const nowFrame = nowFrameUrl ? extractExactOriginSite(nowFrameUrl) : null;
        if (!nowTop || nowTop.site !== summary.site || !nowFrame || nowFrame.site !== summary.site) {
          outcome = { status: "failed", reason: "origin_changed", site: summary.site, message: "Refused: the page or login frame changed origin before filling." };
          return outcome;
        }
        if (form.passwordCount >= 2) {
          outcome = { status: "failed", reason: "password_change_or_signup", site: summary.site, message: "Refused: multiple password fields found." };
          return outcome;
        }
        if (form.formAction) {
          const actionOrigin = extractExactOriginSite(form.formAction);
          if (!actionOrigin || actionOrigin.site !== summary.site) {
            outcome = { status: "failed", reason: "wrong_frame", site: summary.site, message: "Refused: the login form submits to a different origin." };
            return outcome;
          }
        }

        const secret = this.deps.loginStore!.getSecret(summary.id);
        if (!secret) {
          outcome = { status: "failed", reason: "login_missing", site: summary.site, message: "That saved login is no longer available." };
          return outcome;
        }

        const insertField = async (which: "username" | "password", text: string): Promise<boolean> => {
          if (driver.insertVerifiedLoginText) {
            return driver.insertVerifiedLoginText(form!.frameId, text, which);
          }
          await driver.insertText(text);
          return true;
        };

        if (form.hasUsername) {
          const focusedUser = await driver.focusLoginField(form.frameId, "username");
          if (focusedUser) {
            await insertField("username", summary.username);
          }
        }

        // Re-check origin one final time immediately before focusing and typing the password.
        const prePwTop = extractExactOriginSite(urlOf(page) ?? "");
        const prePwFrameUrl = await driver.getFrameUrl(form.frameId);
        const prePwFrame = prePwFrameUrl ? extractExactOriginSite(prePwFrameUrl) : null;
        if (!prePwTop || prePwTop.site !== summary.site || !prePwFrame || prePwFrame.site !== summary.site) {
          await clearOrReload();
          outcome = { status: "failed", reason: "origin_changed", site: summary.site, message: "Refused: the page origin changed right before entering the password." };
          return outcome;
        }

        const focusedPw = await driver.focusLoginField(form.frameId, "password");
        if (!focusedPw) {
          await clearOrReload();
          outcome = { status: "failed", reason: "password_field_unavailable", site: summary.site, message: "Could not focus the password field." };
          return outcome;
        }
        const insertedPw = await insertField("password", secret.password);
        if (!insertedPw) {
          await clearOrReload();
          outcome = { status: "failed", reason: "password_focus_lost", site: summary.site, message: "Password field lost focus before typing; aborted." };
          return outcome;
        }
        await driver.submitLoginForm(form.frameId);

        // Wait ONLY for the visible password field to actually leave the DOM (never trust URL/hash change alone).
        let leftLogin = false;
        for (let i = 0; i < 14; i += 1) {
          await sleep(250);
          if (!(await driver.hasVisiblePasswordField().catch(() => true))) {
            leftLogin = true;
            break;
          }
        }

        if (!leftLogin) {
          // Always clear ALL password fields before releasing the agent lockout.
          await clearOrReload();
          const postForm = await driver.findLoginForm().catch(() => null);
          if (postForm?.hasChallenge) {
            outcome = { status: "needs_you", reason: "challenge", site: summary.site, username: summary.username, message: "Sign-in needs a captcha, 2FA code, or passkey from the person." };
          } else {
            outcome = { status: "failed", reason: "login_form_still_visible", site: summary.site, username: summary.username, message: "The login form stayed on screen after submitting; the password field was cleared." };
          }
          return outcome;
        }

        // Check if the navigated page is a 2FA/captcha challenge.
        const afterForm = await driver.findLoginForm().catch(() => null);
        if (afterForm?.hasChallenge && !afterForm.hasPassword) {
          this.deps.loginStore!.recordUse(summary.id);
          outcome = { status: "needs_you", reason: "challenge", site: summary.site, username: summary.username, message: "Password submitted; the site now asks for a verification code, captcha, or passkey." };
          return outcome;
        }

        this.deps.loginStore!.recordUse(summary.id);
        this.deps.onSignedIn?.(identityId, summary.site);
        outcome = { status: "signed_in", site: summary.site, username: summary.username };
        return outcome;
      } catch {
        await clearOrReload();
        outcome = { status: "failed", reason: "fill_error", site: summary.site, username: summary.username, message: "Sign-in could not be completed; the password field was cleared." };
        return outcome;
      } finally {
        try {
          this.restAfter(cardId, page);
        } finally {
          releaseWindow?.();
        }
        this.deps.record({
          node: `browser:${cardId}`,
          action: "sign_in",
          backend: "managed",
          by: actor,
          ok: outcome.status === "signed_in",
          url: topUrl,
          ...(outcome.status !== "signed_in" ? { error: outcome.reason ?? outcome.status } : {}),
        });
        if (entry) {
          // Never take before/after screenshots on sign_in (null driver passed to end).
          this.actions.end(entry, cardId, {
            ok: outcome.status === "signed_in",
            ...(outcome.status !== "signed_in" ? { error: outcome.message ?? outcome.status, reason: outcome.reason } : {}),
            urlAfter: urlOf(page),
          }, null, { drawn: false, settle: false });
        }
        this.secretLocks.delete(cardId);
      }
    });
  }

  /**
   * One-click autofill triggered by the person on their own browser tile.
   * Serialized, enforces planted-script reload + exact origin/frame/formAction
   * checks, drains active agent reads, and pauses agents so the autofilled
   * password cannot be scraped while the person reviews and submits.
   */
  async fillLoginForPerson(cardId: string, loginId: string): Promise<{ ok: boolean; error?: string }> {
    return this.serial(cardId, async () => {
      const ctx = await this.deps.context(cardId);
      if (!ctx.exists || !ctx.binding || ctx.binding.kind !== "managed") {
        return { ok: false, error: "Browser tile not found." };
      }
      const page = this.guest(ctx.webContentsId);
      const pageId = ctx.webContentsId;
      if (!page || pageId === null || !this.deps.loginStore) {
        return { ok: false, error: "Browser page is not ready." };
      }
      const identityId = ctx.identityId ?? ctx.binding.identityId;
      const topOrigin = extractExactOriginSite(urlOf(page) ?? "");
      if (!topOrigin) return { ok: false, error: "Autofill only works on HTTPS pages (or localhost)." };
      const summary = this.deps.loginStore.getSummary(loginId);
      if (!summary || summary.identityId !== identityId || summary.site !== topOrigin.site) {
        return { ok: false, error: "That saved login does not match this page and profile." };
      }
      const driver = this.driverFor(page, pageId, cardId);
      if (!driver.findLoginForm || !driver.getFrameUrl || !driver.focusLoginField || !driver.clearAllLoginPasswords) {
        return { ok: false, error: "Browser driver does not support autofill." };
      }

      // Reload if an agent previously ran `eval` on this page so no planted script can steal the autofill.
      if (this.evalDirtyPages.has(pageId)) {
        const beforeGen = driver.generation ?? 0;
        page.reload();
        let reloaded = false;
        for (let i = 0; i < 30; i += 1) {
          await sleep(200);
          if (!this.evalDirtyPages.has(pageId) || (driver.generation ?? 0) > beforeGen) {
            this.evalDirtyPages.delete(pageId);
            reloaded = true;
            break;
          }
        }
        if (!reloaded) {
          return { ok: false, error: "Reload the page before autofilling (an agent ran a script here earlier)." };
        }
      }

      const form = await driver.findLoginForm();
      if (!form?.hasPassword) return { ok: false, error: "No password field was found on this page." };
      if (form.passwordCount >= 2) return { ok: false, error: "Autofill is disabled on sign-up or password-change forms." };
      const frameOrigin = extractExactOriginSite(form.frameUrl);
      if (!frameOrigin || frameOrigin.site !== summary.site) {
        return { ok: false, error: "The password field belongs to a different origin than this site." };
      }
      if (form.formAction) {
        const actionOrigin = extractExactOriginSite(form.formAction);
        if (!actionOrigin || actionOrigin.site !== summary.site) {
          return { ok: false, error: "The login form submits to a different origin." };
        }
      }

      // Pause agents on this tile while the person autofills and submits.
      this.hold(cardId, "user", USER_HOLD_MS);
      this.acquireSecretLock(cardId);
      try {
        await this.drainReadersAndPictures(cardId);
        page.focus?.();
        const secret = this.deps.loginStore.getSecret(summary.id);
        if (!secret) return { ok: false, error: "Saved login not found." };
        const insertField = async (which: "username" | "password", text: string): Promise<boolean> => {
          if (driver.insertVerifiedLoginText) {
            return driver.insertVerifiedLoginText(form.frameId, text, which);
          }
          await driver.insertText(text);
          return true;
        };
        if (form.hasUsername) {
          if (await driver.focusLoginField(form.frameId, "username")) {
            await insertField("username", summary.username);
          }
        }
        const prePwFrame = await driver.getFrameUrl(form.frameId);
        if (extractExactOriginSite(prePwFrame ?? "")?.site !== summary.site) {
          await driver.clearAllLoginPasswords().catch(() => {});
          return { ok: false, error: "The login frame changed origin." };
        }
        if (!(await driver.focusLoginField(form.frameId, "password"))) {
          return { ok: false, error: "Could not focus the password field." };
        }
        if (!(await insertField("password", secret.password))) {
          await driver.clearAllLoginPasswords().catch(() => {});
          return { ok: false, error: "Password field lost focus before autofill." };
        }
        this.deps.loginStore.recordUse(summary.id);
        return { ok: true };
      } catch {
        await driver.clearAllLoginPasswords().catch(() => {});
        return { ok: false, error: "Could not fill the login form." };
      } finally {
        this.secretLocks.delete(cardId);
      }
    });
  }
}
