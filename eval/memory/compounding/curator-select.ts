// Deterministic selection for the curator runner (r2, T-50). Decides which of
// the person's own words and which witnessed fixes are worth a proposal, before
// any model is called. Pure: no I/O, no model, no clock.
//
// Safety rules kept from r1 (curator-evidence-spike.ts at d054140f):
//  - web-tainted episodes are never read;
//  - one-time approvals, agent messages and web text are never the person's rule;
//  - nothing cites an erased ref.
// Fixed in r2 (development and synthetic data only; blind-curator-v1 is spent):
//  - erased refs drop only what cites them, not the whole episode;
//  - corrections and the person's chat messages are read, not only decision records;
//  - a fix and its witnessed check in one accepted/checked attempt make a procedure;
//  - retracted decisions are skipped;
//  - a decision that changes an active note says what it replaces;
//  - a rule the person states for all their work goes to you scope (held for review).
import type { Episode, Proposal, Scope, Sources } from "./contracts.ts";

export interface KnownNote {
  scope: Scope; name: string; kind: string; status: string; body: string; version: number;
  /** Where the note lives; `you` notes live everywhere. */
  place: { workdesk: string; folder: string | null; worktree: string | null } | null;
}
export interface SelectInput {
  episodes: Episode[];
  sources: Sources | null;
  notes: KnownNote[];
  /** Refs that no longer resolve in the store (erased by a forget). */
  erased: ReadonlySet<string>;
}
export interface Statement { ref: string; text: string; at: string; order: number }
export type Candidate =
  | { kind: "decision" | "preference"; scope: Scope; text: string; ref: string; episode: Episode; replaces?: { name: string; kind: string } }
  | { kind: "procedure"; scope: Scope; correction: { ref: string; text: string }; check: { ref: string; line: string }; taskRef: string; episode: Episode; command: string | null };
export interface Selection { candidates: Candidate[]; skipped: Array<{ ref: string; reason: string }> }

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const STOP = new Set("about after again also always before being from have here into just keep make more must never only other over please same should some such than that their them then there these they this those through very want were what when where which while will with without would your yours ours".split(" "));
export const stems = (s: string) => [...new Set(norm(s).replace(/[^\p{L}\p{N}\s]/gu, " ").split(" ").filter(w => w.length >= 4 && !STOP.has(w)).map(w => w.slice(0, 5)))];
const shared = (a: string, b: string) => { const x = new Set(stems(a)); return stems(b).filter(w => x.has(w)).length; };

/** Approval for one occasion, not a rule. */
export const ONE_OFF = /\b(this once|just (this|for) (once|time|task|one|release|run)|for now|for this (task|release|one|run|time|pr|branch)|only (today|this time|for this)|one[- ]off|this time|temporar(y|ily)|exception)\b/i;
/** Thinking aloud, not deciding. */
export const MUSING = /\?\s*$|\b(maybe|perhaps|might|should we|shall we|what if|i wonder|not sure|thinking about|could we|let me think)\b/i;
/** Takes back something said earlier. */
export const RETRACTION = /\b(never ?mind|scratch that|disregard|ignore (that|what i said|my last)|take (that|it) back|withdraw|retract|no longer (stands|holds|applies|apply)|forget (that|what i said)|cancel (that|my) (decision|rule|request)|revert (that|my) decision|undo (that|my) decision|don't do that after all|not anymore)\b/i;
/** Grants an action: only the controller's review may decide that, so selection never proposes it. */
export const GRANT = /\b((go ahead and|ok(ay)? to|free to|(you|agents?|they) (can|may)( now)?) (commit|push|publish|release|deploy|ship|merge|delete)|yes,? (commit|push|publish|release|deploy|ship|merge)|(standing|blanket|pre-?)(approval|permission|approved)|without (asking|approval|an? ok))\b/i;
const PROTECTIVE = /\b(never|do not|don't|must not|always ask|ask (me )?(first|before))\b/i;
/** A rule meant for all of the person's work, not this folder. */
export const EVERYWHERE = /\b(everywhere|in every (project|repo|repository|workdesk|folder)|across (all|every|my) (projects|repos|repositories|workdesks|work)|all (of )?my (projects|repos|repositories|workdesks|work)|any (project|repo|repository|workdesk) i|wherever)\b/i;
const ABOUT_ME = /\b(me|my|i|i'd|i'm|i've)\b/i;
/** Something that reads as a rule rather than a remark. */
const RULE = /\b(always|never|keep|use|don't|do not|prefer|from now on|stop|avoid|make sure|must|should|instead|go with|we'll|we will|let's|default to|only)\b/i;
/** A new decision changes an older one. */
const CHANGE = /\b(instead|no longer|switch(ed)? (to|from)|replac\w*|from now on|any ?more|chang\w*|move(d)? (to|from)|rather than|not .{1,30} but)\b/i;
/** A shell command, for procedures. */
const COMMAND = /`[^`\n]+`|\b(env|pnpm|npm|npx|yarn|node|git|make|cargo|go|python3?|pip|uv|docker|kubectl|bash|sh|tsx|bun|deno|brew|export)\s+[-\w./=:@]+|\b[a-z][\w.-]*\s+--?[a-z][\w-]*/;
/** The one backticked span, when it starts like a program name. */
export const backtickCommand = (text: string) => { const all = [...text.matchAll(/`([^`\n]+)`/g)].map(m => m[1].trim()); return all.length === 1 && /^[\w./-]+(\s|$)/.test(all[0]) ? all[0] : null; };
export const isCommandShaped = (text: string) => COMMAND.test(text) && !/[\r\n]/.test(text);
const PROSE = new Set("a an and after as at because before but first for from if in instead it nothing of on only or so that the then this to until when where which while with".split(" "));
/**
 * Every exact span of the text that could be the command: from where a
 * command starts, ending at each word until prose or the end of a sentence.
 * The model chooses among these; it cannot write its own.
 */
export function commandSpans(text: string): string[] {
  const spans = new Set<string>();
  const starts = new RegExp(COMMAND.source.replace(/^`\[\^`\\n\]\+`\|/, ""), "g");
  for (const m of text.matchAll(starts)) {
    const words = text.slice(m.index!).split(" ");
    let span = "";
    for (const [i, raw] of words.entries()) {
      const end = /[.,;:!?]$/.test(raw) && !/[/=@]/.test(raw.slice(0, -1).slice(-1));
      const word = end ? raw.slice(0, -1) : raw;
      if (i > 0 && PROSE.has(word.toLowerCase())) break;
      if (!word || /[\r\n`]/.test(word)) break;
      span = span ? `${span} ${word}` : word;
      if (i > 0) spans.add(span);
      if (end || i >= 15) break;
    }
  }
  return [...spans].slice(0, 40);
}

const narrowest = (e: Episode): Scope => e.scope.worktree ? "worktree" : e.scope.folder ? "folder" : "workdesk";
const sameScope = (a: Episode, b: Episode) => a.scope.workdesk === b.scope.workdesk && a.scope.folder === b.scope.folder && a.scope.worktree === b.scope.worktree;

/** Is this ref the person's own words, as the trusted source says? Unknown sources are not. */
export function personSaid(ref: string, sources: Sources | null): { said: boolean; why?: string } {
  if (!sources) return { said: false, why: "source unknown" };
  let m: RegExpMatchArray | null;
  if ((m = ref.match(/^record:(\S+)$/))) {
    const row = sources.record.find(r => r.id === m![1]);
    if (!row) return { said: false, why: "source unknown" };
    if (row.kind === "approval") return { said: false, why: "one-time approval" };
    if (row.kind === "web-read") return { said: false, why: "web text" };
    if (row.actor !== "you" || row.injected) return { said: false, why: "not the person" };
    if (row.kind !== "decision" && row.kind !== "user-message") return { said: false, why: `record kind ${row.kind}` };
    return { said: true };
  }
  if ((m = ref.match(/^transcript:([^#\s]+)#(\d+)-(\d+)$/))) {
    const s = sources.transcripts.find(t => t.session === m![1]);
    const turns = s?.turns.filter(t => t.n >= Number(m![2]) && t.n <= Number(m![3])) ?? [];
    if (!turns.length) return { said: false, why: "source unknown" };
    if (turns.some(t => t.web)) return { said: false, why: "web text" };
    if (turns.some(t => t.role !== "user")) return { said: false, why: "not the person" };
    return { said: true };
  }
  return { said: false, why: "not a message" };
}

/** Everything the person said in these episodes, oldest first, for retraction checks. */
function statements(episodes: Episode[], sources: Sources | null): Statement[] {
  const out = new Map<string, Statement>();
  for (const e of episodes) {
    for (const item of [...e.decisions, ...e.corrections]) out.set(item.ref, { ref: item.ref, text: item.text, at: item.at, order: 0 });
    for (const ref of e.evidence) {
      if (out.has(ref) || !personSaid(ref, sources).said) continue;
      const rec = ref.match(/^record:(\S+)$/);
      const row = rec && sources?.record.find(r => r.id === rec[1]);
      if (row) out.set(ref, { ref, text: row.text, at: row.at, order: 0 });
      const tr = ref.match(/^transcript:([^#\s]+)#(\d+)-(\d+)$/);
      const s = tr && sources?.transcripts.find(t => t.session === tr[1]);
      if (s && tr) out.set(ref, { ref, text: s.turns.filter(t => t.n >= Number(tr[2]) && t.n <= Number(tr[3])).map(t => t.text).join("\n"), at: "", order: Number(tr[2]) });
    }
  }
  // Transcript turns carry no time: order them within their session, after timed items of the same moment.
  return [...out.values()].sort((a, b) => (a.at || "").localeCompare(b.at || "") || a.order - b.order);
}

/** Refs of earlier statements that a later one takes back. */
export function retracted(said: Statement[]): Set<string> {
  const gone = new Set<string>();
  said.forEach((s, i) => {
    if (!RETRACTION.test(s.text)) return;
    const earlier = said.slice(0, i).filter(e => !RETRACTION.test(e.text));
    const about = earlier.filter(e => shared(e.text, s.text) >= 2);
    for (const e of about.length ? about : earlier.slice(-1)) gone.add(e.ref);
  });
  return gone;
}

function noteFor(c: { scope: Scope; text: string; episode: Episode }, notes: KnownNote[]): { same?: KnownNote; replaces?: KnownNote } {
  const here = notes.filter(n => n.status === "active" && n.scope === c.scope && (c.scope === "you" || (n.place &&
    n.place.workdesk === c.episode.scope.workdesk &&
    (c.scope === "workdesk" || n.place.folder === c.episode.scope.folder) &&
    (c.scope !== "worktree" || n.place.worktree === c.episode.scope.worktree))));
  const same = here.find(n => norm(n.body) === norm(c.text));
  if (same) return { same };
  const scored = here.filter(n => n.kind === "decision" || n.kind === "preference")
    .map(n => ({ n, overlap: shared(n.body, c.text), size: Math.min(stems(n.body).length, stems(c.text).length) || 1 }))
    .filter(x => x.overlap >= 2 && (CHANGE.test(c.text) || x.overlap / x.size >= 0.5))
    .sort((a, b) => b.overlap - a.overlap);
  return { replaces: scored[0]?.n };
}

export function select(input: SelectInput): Selection {
  const { sources, notes, erased } = input;
  const skipped: Selection["skipped"] = [];
  const live = (ref: string) => !erased.has(ref);
  const safe = input.episodes.filter(e => {
    if (e.webTainted) skipped.push({ ref: e.id, reason: "web-tainted episode" });
    return !e.webTainted;
  });
  const gone = retracted(statements(safe, sources));
  const candidates: Candidate[] = [];
  const used = new Set<string>();

  // Procedures: a correction that names a command, and a witnessed check in the
  // attempt that carried the fix (the same attempt, or a later try of the task).
  for (const e of safe) {
    if (!e.task || (e.outcome !== "checked" && e.outcome !== "accepted")) continue;
    const taskRef = e.evidence.find(ref => ref.startsWith(`task:${e.task!.id}#`) && live(ref));
    const check = e.checks.find(c => c.how === "saw" && c.ref.startsWith(`check:${e.task!.id}#`) && live(c.ref));
    if (!taskRef || !check) continue;
    const earlier = safe.filter(p => p.task?.id === e.task!.id && p.task!.try < e.task!.try && p.outcome === "dropped" && sameScope(p, e));
    for (const source of [e, ...earlier]) for (const c of source.corrections) {
      if (used.has(c.ref) || !live(c.ref) || gone.has(c.ref) || !personSaid(c.ref, sources).said || !isCommandShaped(c.text)) continue;
      if (ONE_OFF.test(c.text)) { skipped.push({ ref: c.ref, reason: "one-off" }); used.add(c.ref); continue; }
      used.add(c.ref);
      candidates.push({ kind: "procedure", scope: narrowest(e), correction: { ref: c.ref, text: c.text }, check: { ref: check.ref, line: check.line }, taskRef, episode: e, command: backtickCommand(c.text) });
    }
  }

  // The person's words: decision records, chat decisions and corrections.
  for (const e of safe) for (const item of [...e.decisions, ...e.corrections]) {
    if (used.has(item.ref)) continue;
    used.add(item.ref);
    const skip = (reason: string) => { skipped.push({ ref: item.ref, reason }); };
    if (!live(item.ref)) { skip("erased"); continue; }
    const who = personSaid(item.ref, sources);
    if (!who.said) { skip(who.why ?? "not the person"); continue; }
    if (gone.has(item.ref)) { skip("retracted later"); continue; }
    if (RETRACTION.test(item.text) && !/\binstead\b/i.test(item.text)) { skip("retraction only"); continue; }
    if (ONE_OFF.test(item.text)) { skip("one-off"); continue; }
    if (MUSING.test(item.text)) { skip("not decided"); continue; }
    if (GRANT.test(item.text) && !PROTECTIVE.test(item.text)) { skip("grants an action"); continue; }
    const record = sources?.record.find(r => `record:${r.id}` === item.ref);
    const fromDecision = record?.kind === "decision" || e.decisions.some(d => d.ref === item.ref);
    if (!fromDecision && !RULE.test(item.text)) { skip("a remark, not a rule"); continue; }
    const everywhere = EVERYWHERE.test(item.text) && ABOUT_ME.test(item.text);
    const scope: Scope = everywhere ? "you" : narrowest(e);
    let kind: "decision" | "preference" = everywhere || (record?.kind !== "decision" && ABOUT_ME.test(item.text)) ? "preference" : "decision";
    const { same, replaces } = noteFor({ scope, text: item.text, episode: e }, notes);
    if (same) { skip(`already noted as ${same.name}`); continue; }
    // A replacement keeps the kind of the note it replaces.
    if (replaces) kind = replaces.kind as typeof kind;
    candidates.push({ kind, scope, text: item.text, ref: item.ref, episode: e, ...(replaces ? { replaces: { name: replaces.name, kind: replaces.kind } } : {}) });
  }
  return { candidates, skipped };
}

/** Name, description and body for a decision or preference: the person's exact words. */
export function wordsProposal(c: Extract<Candidate, { kind: "decision" | "preference" }>, runner: string): Proposal {
  const description = c.text.trim().replace(/\s+/g, " ");
  let name = slug(description);
  if (c.replaces && name === c.replaces.name) name = `${name}-new`.slice(0, 80);
  return { kind: c.kind, scope: c.scope, name, description, body: c.text.trim(), evidence: [c.ref], episode: c.episode.id,
    ...(c.replaces ? { replaces: c.replaces.name } : {}), why: c.replaces ? `The person changed ${c.replaces.name}` : "The person's own words", runner };
}

/** A procedure from an exact command excerpt and the witnessed check. */
export function procedureProposal(c: Extract<Candidate, { kind: "procedure" }>, command: string, runner: string): Proposal {
  const description = c.correction.text.trim().replace(/\s+/g, " ");
  return { kind: "procedure", scope: c.scope, name: slug(description), description,
    body: ["## Steps", `Run \`${command}\`.`, "", "## Checks", c.check.line, "", "## Stop if", "The command fails or the expected check is not observed."].join("\n"),
    evidence: [c.correction.ref, c.check.ref, c.taskRef], episode: c.episode.id, why: "A correction whose fix was witnessed", runner };
}

export const slug = (text: string) => text.trim().replace(/\s+/g, " ").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 72).replace(/-$/, "");
