// SPDX-License-Identifier: AGPL-3.0-only
import { claimRows, docPath, jobLine, lookup, obligations, words } from "./document.ts";
import { actor, verdict } from "./review.ts";
import { clean } from "./text.ts";
import { pad, accent, bad, bold, dim, enc, pane, para, warn, type Hint, type Row, type Screen, type UI, type View } from "./ui.ts";
import { reviewCopy as t } from "./copy.ts";

const codeOf=(r:any)=>r?.basis?.match(/^sha256:([a-f0-9]{4})([a-f0-9]{4})[a-f0-9]{56}$/i)?.slice(1).join(" ");
const sameRelease=(a:any,b:any)=>a?.release===b?.release&&a?.state===b?.state&&a?.basis===b?.basis&&a?.documentHash===b?.documentHash&&JSON.stringify(a?.obligations)===JSON.stringify(b?.obligations);
const claimRef=(c:any)=>c.claim+" v"+c.version;
const signed=(x:any)=>x.received?t.received+" · "+t.signed:t.signed;
const complete=(s:any)=>s && Object.keys(t.statement).every(key=>key==="signedPlan"||Array.isArray(s[key]));

export function statementRows(r:any,w:number):Row[] {
  const s=r.statement;
  const rows:Row[]=[];
  if (!complete(s)) return [[bad(t.unavailableStatement)]];
  const own=new Set(s.authorial.map(claimRef));
  const detail=(s:string)=>para(s,w-16).map(row=>[dim("              │ "),...row]);
  for(const [id,heading] of Object.entries(t.statement)) {
    const items=id==="signedPlan"?(s[id]?[s[id]]:[]):id==="signed"?s[id].filter((x:any)=>!own.has(claimRef(x))):s[id];
    if (!items.length) {
      rows.push([...pad([dim(heading)],36),dim(t.none)]);
      continue;
    }
    rows.push([],pane(heading,w));
    for(const x of items) {
      if (x.segments) rows.push(...claimRows(x,w));
      else if (id==="webSources") rows.push(...detail(x.title+" ("+x.host+") · "+x.fetchedAt),...detail(clean(x.url,"verbatim")));
      else if (id==="acknowledged") rows.push(...para(obligations(x.obligation),w,warn));
      else if (id==="overrides") rows.push(...para(claimRef(x),w));
      else if (id==="signedPlan") rows.push(...para(x.plan,w));
      else if (id==="glossaryTerms") rows.push(...para(x.term+" · "+x.claims.map(claimRef).join(", "),w));
      if (x.auditor) rows.push(...para(t.auditor+" · "+verdict(x.auditor),w,warn));
      if (x.decision) rows.push(...detail(actor(x.decision)));
    }
  }
  return rows;
}
export function reportRows(report:any,w:number):Row[] {
  if(!report)return [[dim(t.missing)]];
  const p=report.probes,b=report.residual;
  const rows:Row[]=[pane(t.report,w)];
  if (p) rows.push(...para(t.caught(p.caught,p.total)+" "+(p.rate??t.unknown)+" ("+(p.low??t.unknown)+"–"+(p.high??t.unknown)+")",w),...para(t.sensitivity,w,dim));
  for (const [i,audit] of (report.audits??[]).entries()) {
    if (audit.gap)rows.push(...para(t.gap(i+1,audit.gap.auditorFailed,audit.gap.checkerPassed),w));
  }
  rows.push(...para(b?.reviewed?t.residual(b.reviewed,b.errors,b.bound??t.unknown):t.notReviewed,w));
  rows.push(...para(t.families+"   "+t.agent+"  "+(report.generatorFamilies?.join(", ")||t.unknown)+"   "+t.auditor+"  "+(report.auditorFamilies?.join(", ")||t.unknown),w,dim));
  return rows;
}
function checks(result:any,w:number):Row[] {
  const rows:Row[]=[];
  if(result?.verification) {
    const v=result.verification;
    rows.push(...para(v.exit===2?t.partial:v.exit===0?t.verifiedBundle:t.failedBundle,w,v.exit===0?bold:warn));
    for(const item of v.steps??[]) if(item.outcome!=="passed") rows.push(...para(words(item.step)+" · "+words(item.outcome)+"  "+clean(item.reason??""),w));
    for(const item of v.assurance??[]) if(item.status!=="full") rows.push(...para(words(item.id)+" · "+words(item.status)+"  "+clean(item.reason??""),w));
  }
  if(result?.notWritten?.length){
    rows.push(...para(t.notWritten,w,warn));
    for(const path of result.notWritten) rows.push(...para(clean(path,"verbatim"),w));
  }
  return rows;
}

export class Release implements Screen {
  doc:any;
  release:any;
  id="";
  job:any;
  index=0;
  entering=false;
  stale=false;
  enter(u:UI) {
    if(this.doc?.document!==u.doc) {this.doc=this.release=this.job=undefined;this.id="";}
    this.stale=this.entering=false;this.index=0;
    u.locked=false;
    u.reset();
  }
  event(u:UI,name:string,data:any) {
    if(name==="job"&&this.job?.job===data.job&&data.revision>this.job.revision) this.job=data;
    if (name==="ledger"&&data.type==="release.started"&&data.data?.document===u.doc) this.id=data.data.release;
    if(this.entering && !u.prompting) this.entering=false;
    if(this.entering && (name==="resize" || name==="reset" || name==="state"&&data!=="live"))this.invalidate(u);
    if (this.entering && name==="ledger" && (data.affected||["document.branch_selected","release.gated","release.signed","human.decided","claim.revised","claim.retracted","config.recorded","policy.recorded","glossary.updated"].includes(data.type))) this.invalidate(u);
  }
  invalidate(u:UI) {
    u.reset();
    this.entering=false;
    this.stale=true;
    u.locked=true;
    u.cancel(t.releaseChanged);
  }
  async refresh(u:UI) {
    if (!u.doc || !u.api.has("getDocument"))return;
    const doc=await u.api.get(docPath(u));
    if (this.job && u.api.has("getJob")) {
      const j=await u.api.get("/v1/jobs/"+enc(this.job.job));
      if (this.job && j.job===this.job.job && j.revision>=this.job.revision) this.job=j;
    }
    const id=this.id||doc.release?.release;
    const r=id&&u.api.has("getRelease")?await u.api.get("/v1/releases/"+enc(id)):undefined;
    if (u.page!==5||doc.document!==u.doc)return;
    if (!sameRelease(this.release,r) || doc.title!==this.doc?.title) {
      if(this.entering && u.prompting) this.invalidate(u);
      else {u.reset();this.index=0;}
    }
    this.release=r;this.doc=doc;
    if(!this.job && !r?.bundle && r?.state==="signed" && u.api.has("listJobs")){
      const {items}=await u.api.get("/v1/jobs");
      this.job=items.find((j:any)=>j.kind==="release_finish"&&j.document===u.doc);
    }
  }
  get issues():any[] {
    const all=this.release?.obligations??[];
    const own=all.filter((o:any)=>o.code==="unsigned_authorial");
    return all.flatMap((o:any)=>o.code==="unsigned_authorial"?(o===own[0]?[{...o,count:own.length}]:[]):[o]);
  }
  get bundle(){return this.job?.result?.bundle??this.release?.bundle??this.doc?.bundle;}
  get busy(){return ["running","queued"].includes(this.job?.state)||this.release?.state==="running";}
  signable(u:UI) {
    const r=this.release;
    return !this.busy&&!this.stale&&r?.state==="ready"&&complete(r.statement)&&r.documentHash===this.doc?.documentHash&&!!codeOf(r)&&u.api.can("signRelease");
  }
  view(u:UI):View {
    if(!u.prompting)this.entering=false;
    const r=this.release,w=u.width,rows:Row[]=[],keys:Hint[]=[];
    const v:View={title:t.release,rows,keys};
    if (this.stale) {
      rows.push(...para(t.releaseChanged,w,warn));
      keys.push(["Esc",t.less],["Enter",t.reload]);
      return v;
    }
    if (!this.doc) {rows.push([dim(u.doc?t.loading:t.emptyDoc)]);return v;}
    rows.push(...para(this.doc.title,w,bold));
    if (this.job) {
      rows.push(...para(jobLine(this.job),w,dim));
      if (this.job.error) rows.push(...para(this.job.error.message,w,bad));
    }
    if (!r) rows.push([],...para(this.busy?t.running:t.releaseEmpty,w,dim));
    else {
      for(const n of r.notices??[]) rows.push(...para([lookup(t.notices,n.code),n.source,n.at].filter(Boolean).join(" · "),w,bad));
      if (r.state==="running") rows.push([dim(t.running)]);
      else if(r.state==="stale") rows.push(...para(lookup(t.staleReason,r.staleReason)+" "+t.regate,w,warn));
      else if(r.state==="interrupted") rows.push(...para(t.interrupted,w,warn));
      else if(r.state==="blocked") {
        rows.push([],[bold(t.obligationCount(r.obligations.length))]);
        const all=this.issues;
        this.index=Math.max(0,Math.min(this.index,all.length-1));
        if(all.length>1)keys.push(["↑↓",t.move]);
        for(const [i,o] of all.entries()){
          const here=i===this.index;
          if(here)v.focus=rows.length;
          const line=obligations(o)+(o.resolve==="configure"?" · "+t.configure:"");
          rows.push(...para((here?"› ":"  ")+line,w,here?accent:dim));
        }
        const issue=all[this.index];
        if(issue?.resolve==="decide"&&u.api.has("listQueue"))keys.push(["Enter",t.enterDecision]);
        if(issue?.resolve==="acknowledge"&&issue.basis&&u.api.can("recordDecisions")&&u.seen)keys.push(["a",t.acknowledge]);
      } else if(r.state==="ready"||r.state==="signed") {
        if(r.state==="signed") {
          rows.push(...para(signed(r)+" · "+(r.signedAt??t.unknown),w,bold));
          if(!this.bundle&&this.job?.state==="running")rows.push([dim(t.wait)]);
        } else rows.push(...para(t.ready+" · "+t.until+" "+(r.validUntil??t.unknown),w,accent));
        if(this.bundle) rows.push([],pane(t.bundle,w,true),...para(clean(this.bundle.file,"verbatim"),w,bold),...para(this.bundle.sha256,w));
        rows.push(...checks(this.job?.result,w),[],...reportRows(r.report,w),[],...statementRows(r,w));
        if(r.state==="ready") {
          if(this.signable(u)) {
            if(!u.seen)v.readToEnd=t.readStatement;
            rows.push([],u.seen?[bold(t.code+"    "+codeOf(r))]:[]);
            if(u.seen)keys.push(["s",t.sign]);
            if(this.entering&&u.prompting)v.focus=rows.length-1;
          } else if (!complete(r.statement)||!codeOf(r)||this.doc.documentHash!==r.documentHash)rows.push(...para(t.unavailableStatement,w,warn));
        }
      } else rows.push([warn(t.unknownState)]);
    }
    if(!this.busy) {
      if(r?.state!=="signed"&&u.api.can("startRelease"))keys.push(["g",t.checkRelease]);
      if(u.api.can("exportBundle")) keys.push(["b",t.export]);
      if(this.bundle&&u.api.can("verifyBundle"))keys.push(["v",t.verify]);
    }
    return v;
  }
  key(u:UI,k:string) {
    if(this.stale) {
      if(k==="esc"||k==="enter") {this.stale=u.locked=false;u.reset();u.refresh();}
      return true;
    }
    if(!this.doc||this.busy) return false;
    const r=this.release,issue=this.issues[this.index];
    if(r?.state==="blocked"&&issue) {
      if(k==="up"||k==="down"){this.index=Math.max(0,Math.min(this.issues.length-1,this.index+(k==="up"?-1:1)));return true;}
      if(k==="enter"&&issue.resolve==="decide"&&u.api.has("listQueue")) {
        u.go(3,{from:5,claim:issue.claim?.claim,authorial:issue.code==="unsigned_authorial",sample:issue.code==="sample_unreviewed"});return true;
      }
      if(k==="a"&&issue.resolve==="acknowledge"&&issue.basis&&u.api.can("recordDecisions")&&u.seen) {
        u.confirm(obligations(issue)+" · "+t.acknowledgePrompt,t.acknowledge,async (key,reason)=>{
          if(!reason.trim()||issue.basis!==this.issues[this.index]?.basis)return;
          await u.command("recordDecisions","/v1/human/decisions",{decisions:[{decision:"acknowledge",release:r.release,basis:issue.basis,reason}]},key);
        },{input:"",required:true,fresh:true});
        return true;
      }
    }
    if(k==="g"&&r?.state!=="signed"&&u.api.can("startRelease")) {
      u.confirm(t.gate(this.doc.title),t.checkRelease,async key=>{
        const reply=await u.command("startRelease","/v1/releases",{document:u.doc},key);
        this.id=reply.release;this.job=reply.job;u.refresh();
      });
    } else if(k==="s"&&this.signable(u)){
      if(!u.seen){u.note(t.readEnd);return true;}
      this.entering=true;
      const valid=(value:string)=>value.trim().replaceAll(" ","").toLowerCase()===codeOf(r)!.replaceAll(" ","").toLowerCase();
      u.confirm(this.doc.title+" · "+t.signPrompt,t.sign,async(key,value)=>{
        if(!valid(value)||!this.entering||!sameRelease(r,this.release)||!this.signable(u))return;
        this.entering=false;
        const result=await u.command("signRelease","/v1/releases/"+enc(r.release)+"/sign",{documentHash:r.documentHash,basis:r.basis},key);
        this.job=result.job;u.reset();u.refresh();
      },{input:"",required:true,fresh:true,validate:value=>valid(value)?undefined:t.wrong});
    } else if(k==="b"&&u.api.can("exportBundle")) {
      u.confirm(t.exportPrompt(this.doc.title),t.export,async key=>{
        this.job=(await u.command("exportBundle","/v1/bundles",{document:u.doc,...(r?.state==="signed"?{release:r.release}:{})},key)).job;
      });
    } else if(k==="v"&&this.bundle&&u.api.can("verifyBundle")){
      const file=this.bundle.file;
      u.confirm(t.verifyPrompt(clean(file,"verbatim")),t.verify,async key=>{
        this.job=(await u.command("verifyBundle","/v1/bundles/verify",{file},key)).job;
      });
    } else return false;
    return true;
  }
}

