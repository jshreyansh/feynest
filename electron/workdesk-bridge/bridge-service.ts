import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import * as L from "../../shared/workdesk-links.js";
import { columnOf, hasVerifiedDoneWhenProof, recordThenCreated, recordThenOutcome, syncThenStatus, type Task } from "../../shared/task.js";
import type { TaskStore } from "../task-store.js";
import { WorkdeskLinkStore } from "./link-store.js";
interface Deps {
  messagesFile?: string;
  linkStore: WorkdeskLinkStore;
  taskStore?: Pick<TaskStore, "get" | "all" | "create" | "change">;
  listLocalWorkdesks: () => Array<{ id: string; name: string; status: L.WorkdeskPartnerStatus }>;
  listRemoteWorkdesks?: () => Array<{ hostId: string; hostName: string; workdeskId: string; name: string; status: L.WorkdeskPartnerStatus }>;
  deliverToManager: (to: L.WorkdeskAddress, card: L.WorkdeskMessageCard) => Promise<{ status: "working" | "replied" | "asleep" | "failed"; reply?: string; replyArtifacts?: L.WorkdeskMessageArtifactRef[]; error?: string }>;
  wakeWorkdesk?: (to: L.WorkdeskAddress) => Promise<boolean>;
  emitChanged?: () => void;
  emitMessageChanged?: (card: L.WorkdeskMessageCard) => void;
  now?: () => number;
  newId?: () => string;
}
type ThenAction = "created" | "skipped_unproved" | "skipped_already_created" | "skipped_unlinked" | "skipped_disallowed" | "skipped_off" | "needs_approval" | "skipped_remote_unsupported";
const self = (workdeskId: string): L.WorkdeskAddress => L.parseWorkdeskAddress({ hostId: "self", workdeskId });
export class WorkdeskBridgeService {
  private messages: L.WorkdeskMessageCard[] = [];
  private created = new Map<string, Task>();
  constructor(private readonly deps: Deps) {
    if(deps.messagesFile && fs.existsSync(deps.messagesFile)) try {
      const data=JSON.parse(fs.readFileSync(deps.messagesFile,'utf8'));
      if(!Array.isArray(data)) throw new Error('Invalid messages file.');
      let reconciled=false;
      const at=this.now();
      this.messages=data.map((card:L.WorkdeskMessageCard)=>{
        if(card && (card.status==='working' || card.status==='waking')) {
          reconciled=true;
          return {...card,status:'failed' as const,error:'Interrupted when Feynest restarted.',updatedAt:at};
        }
        return card;
      });
      if(reconciled) this.saveMessages();
    } catch(error) { console.warn('Corrupt link messages skipped:',error); fs.renameSync(deps.messagesFile,`${deps.messagesFile}.corrupt.${Date.now()}`); }
    deps.linkStore.subscribe(() => deps.emitChanged?.());
  }
  private saveMessages():void {
    const file=this.deps.messagesFile; if(!file) return;
    fs.mkdirSync(path.dirname(file),{recursive:true}); const tmp=`${file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp,JSON.stringify(this.messages),{mode:0o600}); fs.renameSync(tmp,file); } finally { if(fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
  async deliverHeldForWorkdesk(workdeskId:string):Promise<number> {
    let delivered=0;
    for(const card of this.messages.filter(c=>c.status==='held' && L.sameWorkdeskAddress(c.to,self(workdeskId)))) {
      try { this.allowed(card.from,card.to); await this.deliver(card,false); delivered++; } catch(error) { this.transition(card,{status:'failed',error:String(error)}); }
    } return delivered;
  }
  private now(): number { return (this.deps.now ?? Date.now)(); }
  private targets(): Omit<L.WorkdeskLinkTarget, "linked">[] {
    return [ ...this.deps.listLocalWorkdesks().map(w => ({ address: self(w.id), name: w.name, hostName: "This Mac", status: w.status })), ...(this.deps.listRemoteWorkdesks?.() ?? []).map(w => ({ address: { hostId: w.hostId, workdeskId: w.workdeskId }, name: w.name, hostName: w.hostName, status: w.status })) ];
  }
  private meta(address: L.WorkdeskAddress) {
    const target = this.targets().find(t => L.sameWorkdeskAddress(t.address, address));
    return { partnerName: target?.name ?? address.workdeskId, partnerHostName: target?.hostName ?? address.hostId, partnerStatus: target?.status ?? "offline" as L.WorkdeskPartnerStatus };
  }
  private view(link: L.WorkdeskLink, viewer: L.WorkdeskAddress): L.WorkdeskLinkView {
    const partner = L.sameWorkdeskAddress(link.a, viewer) ? link.b : link.a;
    const view = L.projectLinkForViewer(link, viewer, this.meta(partner));
    if (!view) throw new L.WorkdeskLinkError("Viewer is not part of this workdesk link.", "not_member");
    return view;
  }
  listLinks(id: string): L.WorkdeskLinkView[] { const viewer = self(id); return this.deps.linkStore.listForWorkdesk(viewer).map(l => this.view(l, viewer)); }
  listTargets(id: string): L.WorkdeskLinkTarget[] {
    const viewer = self(id);
    return this.targets().filter(t => !L.sameWorkdeskAddress(t.address, viewer)).map(t => { const link = this.deps.linkStore.getPair(viewer, t.address); return { ...t, linked: !!link, ...(link ? { linkId: link.id } : {}) }; });
  }
  createLink(input: L.CreateWorkdeskLinkInput): L.WorkdeskLinkView {
    const from = self(input.fromWorkdeskId), partner = L.parseWorkdeskAddress(input.partner);
    const pair = L.normalizeLinkEndpoints(from, partner);
    const link = this.deps.linkStore.createLink({ ...pair, userApproved: input.userApproved, whoCanStart: L.viewerWhoCanStartToCanonical(pair, from, input.whoCanStart ?? "both"), canSend: input.canSend, whenAsleep: input.whenAsleep, now: this.now() });
    return this.view(link, from);
  }
  updateLink(input: L.UpdateWorkdeskLinkInput): L.WorkdeskLinkView { const viewer = self(input.viewerWorkdeskId); return this.view(this.deps.linkStore.updateLink({ ...input, viewer, now: this.now() }), viewer); }
  removeLink(id: string, viewer: string): { removed: boolean } { const removed=this.deps.linkStore.removeLink(id,self(viewer)); if(removed) { const old=this.messages.filter(c=>c.linkId===id); this.messages=this.messages.filter(c=>c.linkId!==id); this.saveMessages(); for(const c of old) this.deps.emitMessageChanged?.({...c,status:'failed',error:'Workdesk unlinked.'}); this.deps.emitChanged?.(); } return {removed}; }
  listLinkedForAgent(id: string) { return this.listLinks(id).map(v => ({ partnerName: v.partnerName, address: v.partner, status: v.partnerStatus, canStartFromHere: v.canStartFromHere, canSendFollowupsFromHere: v.canSendFollowupsFromHere, whenAsleep: v.whenAsleep })); }
  listMessages(id: string): L.WorkdeskMessageCard[] { const viewer = self(id); return structuredClone(this.messages.filter(c => L.sameWorkdeskAddress(c.from, viewer) || L.sameWorkdeskAddress(c.to, viewer)).sort((a,b) => b.createdAt - a.createdAt)); }
  private transition(card: L.WorkdeskMessageCard, patch: Partial<L.WorkdeskMessageCard>): L.WorkdeskMessageCard { Object.assign(card, patch, { updatedAt: this.now() }); this.saveMessages(); this.deps.emitMessageChanged?.(structuredClone(card)); return structuredClone(card); }
  private allowed(from: L.WorkdeskAddress, to: L.WorkdeskAddress): L.WorkdeskLink {
    const link = this.deps.linkStore.getPair(from, to);
    if (!link) throw new L.WorkdeskLinkError("These workdesks are not linked.", "not_linked");
    if (!L.canViewerStart(link, from)) throw new L.WorkdeskLinkError("This workdesk cannot start a conversation.", "not_allowed_to_start");
    return link;
  }
  private async deliver(card: L.WorkdeskMessageCard, wake: boolean): Promise<L.WorkdeskMessageCard> {
    this.allowed(card.from, card.to);
    try {
      if (wake) {
        this.transition(card, { status: "waking" });
        if (!await this.deps.wakeWorkdesk?.(card.to)) return this.transition(card, { status: "failed", error: "Could not wake the workdesk." });
      }
      this.allowed(card.from, card.to);
      return this.transition(card, await this.deps.deliverToManager(structuredClone(card.to), structuredClone(card)));
    } catch (error) { return this.transition(card, { status: "failed", error: error instanceof Error ? error.message : String(error) }); }
  }
  async sendMessage(input: L.SendWorkdeskMessageInput): Promise<L.WorkdeskMessageCard> {
    const from = self(input.fromWorkdeskId), to = L.parseWorkdeskAddress(input.to), link = this.allowed(from, to);
    if (typeof input.body !== "string" || !input.body.trim() || input.body.trim().length > 16000) throw new L.WorkdeskLinkError("A message needs 1 to 16000 characters.", "invalid_body");
    const at = this.now();
    const card: L.WorkdeskMessageCard = { id: (this.deps.newId ?? randomUUID)(), linkId: link.id, from, to, fromLabel: this.meta(from).partnerName, toLabel: this.meta(to).partnerName, body: input.body.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim(), attachments: validateMessageAttachments(input.attachments), status: "sent", createdAt: at, updatedAt: at };
    this.messages.unshift(card);
    // Active conversations outlive the terminal history budget.
    for (let i = this.messages.length - 1; this.messages.length > 200 && i >= 0; i--) {
      if (["replied", "failed"].includes(this.messages[i].status)) this.messages.splice(i, 1);
    }
    this.transition(card, { status: "sent" });
    if (this.meta(to).partnerStatus !== "online") {
      if (link.whenAsleep === "hold") return this.transition(card, { status: "held" });
      if (link.whenAsleep === "ask") return this.transition(card, { status: "asleep" });
      return this.deliver(card, true);
    }
    return this.deliver(card, false);
  }
  async resolveAsleepMessage(id: string, action: "wake" | "hold"): Promise<L.WorkdeskMessageCard> {
    const card = this.messages.find(c => c.id === id);
    if (!card || !["asleep", "held"].includes(card.status)) throw new L.WorkdeskLinkError("Message is not awaiting a wake decision.", "invalid_message");
    this.allowed(card.from, card.to);
    if (action !== "wake" && action !== "hold") throw new L.WorkdeskLinkError("Invalid wake decision.", "invalid_action");
    return action === "hold" ? this.transition(card, { status: "held" }) : this.deliver(card, true);
  }
  recordReply(id: string, reply: string, replyArtifacts?: L.WorkdeskMessageArtifactRef[]): L.WorkdeskMessageCard | null { const card = this.messages.find(c => c.id === id); return card ? this.transition(card, { status: "replied", reply, replyArtifacts: structuredClone(replyArtifacts) }) : null; }
  recordFailure(id: string, error: string): L.WorkdeskMessageCard | null { const card = this.messages.find(c => c.id === id); return card && (card.status === "working" || card.status === "waking") ? this.transition(card, { status: "failed", error }) : null; }
  evaluateTaskThenClauses(sourceTask: Task, approvedClauseId?: string): Array<{ clauseId: string; action: ThenAction; taskId?: string }> {
    const proved = hasVerifiedDoneWhenProof(sourceTask), store = this.deps.taskStore;
    return (sourceTask.then ?? []).map(clause => {
      const result = (action: ThenAction, taskId?: string) => {
        if(action !== 'created' && action !== 'skipped_already_created') store?.change(sourceTask.workdesk,sourceTask.id,'feynest',(t,ctx)=>recordThenOutcome(t,ctx,clause.id,action==='needs_approval'?'pending_approval':action,action==='needs_approval'?'Waiting for your approval to create this follow-up.':undefined));
        return {clauseId:clause.id,action,...(taskId?{taskId}:{})};
      };
      if(clause.outcome === 'dismissed') return {clauseId:clause.id,action:'skipped_off' as const};
      if (!proved) return result("skipped_unproved");
      const key = `${sourceTask.id}::${clause.id}`;
      const current = store?.get(sourceTask.workdesk, sourceTask.id) ?? sourceTask;
      if (clause.createdTaskRef || current.then?.find(c => c.id === clause.id)?.createdTaskRef) return result("skipped_already_created");
      // Persisted downstream identity includes the clause key, recovering even if recording on the source failed.
      const previous = this.created.get(key) ?? store?.all().find(t => t.madeFrom?.taskId === sourceTask.id && t.madeFrom?.workdeskId === sourceTask.workdesk && t.startFrom.some(r => r.kind === "link" && r.target === key));
      if (previous) { this.recordCreated(sourceTask, clause.id, previous); return result("skipped_already_created", previous.id); }
      if (clause.policy === "off") return result("skipped_off");
      const link = this.deps.linkStore.getPair(self(sourceTask.workdesk), clause.target);
      if (!link) return result("skipped_unlinked");
      if (!L.canViewerSendFollowup(link, self(sourceTask.workdesk))) return result("skipped_disallowed");
      if (clause.policy === "ask" && approvedClauseId !== clause.id) return result("needs_approval");
      if (clause.target.hostId !== "self") return result("skipped_remote_unsupported");
      if (!store) throw new Error("Task store is required for follow-ups.");
      const label = `T-${sourceTask.n} ${sourceTask.title}`;
      const task = store.create(clause.target.workdeskId, { title: clause.title, body: clause.body, doneWhen: clause.doneWhen, madeFrom: { kind: "task", label, target: sourceTask.id, hostId: "self", workdeskId: sourceTask.workdesk, workdeskName: this.meta(self(sourceTask.workdesk)).partnerName, taskId: sourceTask.id }, startFrom: [{ kind: "link", label, target: key }] }, "feynest");
      this.created.set(key, task); this.recordCreated(sourceTask, clause.id, task); return result("created", task.id);
    });
  }
  resolveThenClause(workdeskId:string,taskId:string,clauseId:string,action:'approve'|'dismiss') {
    const store=this.deps.taskStore, task=store?.get(workdeskId,taskId);
    if(!task || !task.then?.some(c=>c.id===clauseId)) throw new Error('Follow-up not found.');
    if(action==='dismiss') return store!.change(workdeskId,taskId,'user',(t,ctx)=>recordThenOutcome(t,ctx,clauseId,'dismissed'));
    if(action!=='approve') throw new Error('Invalid follow-up decision.');
    return this.evaluateTaskThenClauses({...task,then:task.then.filter(c=>c.id===clauseId)},clauseId)[0];
  }
  private recordCreated(source: Task, clauseId: string, task: Task): void {
    this.deps.taskStore?.change(source.workdesk, source.id, "feynest", (t, ctx) => recordThenCreated(t, ctx, clauseId, { hostId: "self", workdeskId: task.workdesk, workdeskName: this.meta(self(task.workdesk)).partnerName, taskId: task.id, taskN: task.n, status: columnOf(task), createdAt: task.created }));
  }
  syncDownstreamTaskStatus(task: Task): boolean {
    const ref = task.madeFrom, store = this.deps.taskStore;
    if (!store || ref?.kind !== "task" || !ref.workdeskId || !ref.taskId || (ref.hostId && ref.hostId !== "self")) return false;
    const source = store.get(ref.workdeskId, ref.taskId), status = columnOf(task);
    if (!source?.then?.some(c => c.createdTaskRef?.taskId === task.id && c.createdTaskRef.workdeskId === task.workdesk && c.createdTaskRef.hostId === "self" && c.createdTaskRef.status !== status)) return false;
    store.change(ref.workdeskId, ref.taskId, "feynest", (t, ctx) => syncThenStatus(t, ctx, task.id, status)); return true;
  }
}

export function validateMessageAttachments(raw:unknown):L.WorkdeskMessageArtifactRef[]|undefined {
  if(raw===undefined) return undefined;
  const bad=()=>{throw new L.WorkdeskLinkError('Invalid message attachments. Use references without host filesystem paths.','invalid_attachments');};
  if(!Array.isArray(raw) || raw.length>10) return bad();
  return raw.map(item=>{
    if(!item || typeof item!=='object' || Array.isArray(item)) return bad();
    if(item.kind!==undefined && !['artifact','task','note','file'].includes(item.kind)) return bad();
    if(item.path!==undefined) return bad();
    if(typeof item.title!=='string' || item.title.length>240 || (item.summary!==undefined && (typeof item.summary!=='string' || item.summary.length>2000))) return bad();
    const clean=(s:string)=>s.replace(/[\x00-\x1f\x7f]/g,'');
    if(item.id!==undefined && (typeof item.id!=='string' || !/^[A-Za-z0-9._-]{1,200}$/.test(item.id))) return bad();
    return {title:clean(item.title),...(item.id?{id:item.id}:{}),...(item.kind?{kind:item.kind}:{}),...(item.summary?{summary:clean(item.summary)}:{})};
  });
}
