// SPDX-License-Identifier: AGPL-3.0-only
import { clean } from "./text.ts";
import { accent, bad, beside, bold, dim, enc, pad, pane, para, short, txt, warn, type Cell, type Hint, type Row, type Screen, type UI, type View } from "./ui.ts";
import { reviewCopy as t } from "./copy.ts";

export function lookup(table: object, key: string, fallback = t.unknown): string {
  return Object.hasOwn(table,key) ? (table as Record<string,string>)[key]! : fallback;
}
export const words = (s: string) => clean(String(s)).replaceAll("_"," ");
export function reason(s: string) {
  if (!s) return t.missing;
  return lookup(t.reasons,s,/^[A-Z]-/.test(s) || /handle|basis|fragment|ledger|projection/i.test(s) ? t.unknownCheck : words(s));
}

export function label(c:any, blind=false):string {
  if (blind) return t.sample;
  if (c.state==="retracted") return t.removed;
  if (c.state && !["active","escalated","parked"].includes(c.state)) return t.labels.unverified;
  const name=lookup(t.labels,c.label,t.labels.unverified);
  if (c.label==="verified" || c.label==="rejected") {
    if (!Object.hasOwn(t.by,c.by)) return t.labels.unverified;
    return name+" "+lookup(t.by,c.by);
  }
  return name;
}
export function tag(c:any,blind=false,text=label(c,blind)):Cell {
  const name=label(c,blind);
  const style = name.startsWith(t.labels.rejected) ? bad(text)
    : name===t.labels.verified+" "+t.by.D ? {text,bold:true,color:"green"}
    : name===t.labels.authorial ? {text,color:"blue"}
    : name.startsWith(t.labels.verified) || blind ? txt(text) : warn(text);
  return text && name.startsWith(text+" ") ? {...style,keepWithNext:true} : style;
}
export function sentence(c:any,blind=false):string {
  let text="";
  for(const s of c.segments??[]) {
    if (s.style==="status" || (blind && s.style==="kernel_mark")) continue;
    if (s.style==="quote" || s.style==="query") text+="“"+s.text+"”";
    else if (s.style==="cite") text+=(text.endsWith(" ")?"":" ")+(s.text.startsWith("[")?s.text:"["+s.text+"]");
    else if (s.style==="absence") text+=t.search+" · "+s.text;
    else text+=s.text;
  }
  return clean(text,"verbatim",true);
}
export function note(c:any):string {
  const name=label(c);
  if (name===t.removed) return t.removed;
  if (name===t.labels.pending) return c.missing?.length?c.missing.map(reason).join(" · "):t.missing;
  if (name===t.labels.authorial) return c.decision?.decision==="sign"?t.recorded:t.own;
  if (name===t.labels.accepted_unverified) return t.accepted;
  if (name===t.labels.unverified) return t.unverified;
  if (name.startsWith(t.labels.rejected)) return reason(c.reason);
  return c.by==="M"?t.model:c.by==="H"?t.person:c.kind==="quote"?t.match:t.rule;
}

// Only server label fields can fill the margin. A wrapped source line stays to its right.
export function claimRows(c:any,w:number,opts:{selected?:boolean;blind?:boolean;aside?:string;heading?:boolean;muted?:boolean;omitted?:boolean}={}): Row[] {
  const name=label(c,opts.blind);
  const margin=16, side=opts.aside && w>=94 ? 29 : 0;
  const parts=name.split(/ (?=by |unverified$)/);
  if (name===t.labels.authorial) parts.push(t.noSource);
  const mark=opts.selected?accent("› "):"  ";
  const tags:Row[]=parts.map((s,i)=>[i?"  ":mark,i && name===t.labels.authorial?dim(s):tag(c,opts.blind,s)]);
  const copy=opts.omitted?t.omitted:sentence(c,opts.blind);
  const body=para(copy,w-margin-side,opts.omitted||opts.muted?dim:opts.selected||opts.heading?bold:txt);
  const rows:Row[]=Array.from({length:Math.max(tags.length,body.length)},(_,i)=>[...pad(tags[i]??[],margin-2),dim("│ "),...(body[i]??[])]);
  if (side) return beside(rows,w-side+3,para(opts.aside!,side-3,dim));
  if (opts.aside && (opts.selected || opts.omitted || c.label==="pending")) {
    rows.push(...para(opts.aside,w-margin,dim).map(row=>[" ".repeat(margin),...row]));
  }
  return rows;
}

export async function pages(u:UI,path:string) {
  let result=await u.api.get(path);
  const items=[...result.items], seen=new Set();
  while (result.nextPage && !seen.has(result.nextPage)) {
    seen.add(result.nextPage);
    result=await u.api.get(path+(path.includes("?")?"&":"?")+"page="+enc(result.nextPage));
    items.push(...result.items);
  }
  if (result.nextPage || result.total>items.length) u.note(t.incomplete);
  return items;
}
export function docPath(u:UI) { return "/v1/documents/"+enc(u.doc); }
export const jobLine=(j:any)=>lookup(t.jobs,j.kind,t.job)+" · "+lookup(t.states,j.state)+" "+clean(j.progress?.phase??"");
export function obligations(o:any):string {
  return [lookup(t.obligation,o.code),o.probes?t.caught(o.probes.caught,o.probes.total):"",o.source,o.session,o.flag?words(o.flag):"",o.check?reason(o.check):"",o.reason?reason(o.reason):"",o.count,o.claim?.handle].filter(x=>x!==undefined&&x!=="").join(" · ");
}
export function flatten(sections:any[]) {
  const all:{c:any;heading?:boolean;omitted?:boolean}[]=[];
  for (const section of sections) {
    if (section.heading) all.push({c:section.heading,heading:true});
    const omitted=[...section.omitted];
    for(const [n,p] of section.paragraphs.entries()) {
      for (const c of p.claims) all.push({c});
      for (const c of omitted.filter(x=>x.paragraph===n)) all.push({c,omitted:true});
    }
    for (const c of omitted.filter(x=>x.paragraph>=section.paragraphs.length)) all.push({c,omitted:true});
  }
  return all;
}

export class Document implements Screen {
  doc:any;
  items:ReturnType<typeof flatten>=[];
  section=0;
  total=1;
  selected=0;
  list:"list"|"branches"|"removed"|"changes"|""="";
  entries:any[]=[];
  index=0;
  job:any;
  enter(u:UI) {
    this.list="";
    if (this.doc?.document!==u.doc) { this.items=[];this.selected=this.section=0;this.doc=undefined;this.job=undefined; }
  }
  async refresh(u:UI) {
    if (this.job && u.api.has("getJob")) {
      const job=await u.api.get("/v1/jobs/"+enc(this.job.job));
      if (job.revision>=this.job.revision) this.job=job;
    }
    if ((!u.doc||this.list==="list") && u.api.has("listDocuments")) {
      this.entries=await pages(u,"/v1/documents");
      if (!u.doc && this.entries.length) this.list="list";
      if (!u.doc || this.list==="list") return;
    }
    if (!u.doc||!u.api.has("getDocument")) return;
    const path=docPath(u);
    let doc=await u.api.get(path);
    if (this.list==="changes") {
      this.entries=doc.output.outdated.flatMap((ref:any)=>doc.sections.flatMap((s:any)=>s.claims.filter((c:any)=>c.claim===ref.claim)));
      return;
    }
    if (this.list==="removed") {
      this.entries=await pages(u,"/v1/claims?document="+enc(u.doc)+"&label=rejected");
      return;
    }
    if (this.list==="branches") { this.entries=doc.branches; return; }
    const sections=doc.sections??[];
    this.total=sections.reduce((n:number,s:any)=>n+s.claims.length,0)>300?sections.length:1;
    this.section=Math.max(0,Math.min(this.section,this.total-1));
    if (!u.api.has("renderDocument")) { this.doc=doc;this.items=[];return; }
    const model=await u.api.get(path+"/render?view=terminal"+(this.total>1?"&section="+enc(sections[this.section].section):""));
    if (model.documentHash!==doc.documentHash) doc=await u.api.get(path);
    if (model.documentHash!==doc.documentHash) { u.refresh(); return; }
    const current=this.items[this.selected]?.c.claim;
    this.items=flatten(model.sections);
    this.selected=Math.max(0,this.items.findIndex(x=>x.c.claim===current));
    this.doc=doc;
  }
  view(u:UI):View {
    const doc=this.doc,w=u.width,rows:Row[]=[],keys:Hint[]=[];
    const view:View={title:doc?.title??t.document,rows,keys};
    if (this.list) {
      this.index=Math.max(0,Math.min(this.entries.length-1,this.index));
      if (!this.entries.length) rows.push([dim(this.list==="removed"?t.noRemoved:t.emptyDoc)]);
      else {
        keys.push(["↑↓",t.move],["Enter",this.list==="branches"?t.switch:t.choose]);
        this.entries.forEach((x,i)=>{
          if (i===this.index) view.focus=rows.length;
          if (this.list==="changes") rows.push([i===this.index?accent("› "):"  ",...pad([tag(x)],21),dim("│ "),bold(clean(x.handle)+" v"+x.version),dim("  "+note(x))]);
          else if (this.list==="removed") rows.push(...claimRows(x,w,{selected:i===this.index,aside:note(x)}),[]);
          else rows.push([i===this.index?accent("› "):"  ",short(clean(x.title??x.branch),w-3)]);
        });
      }
      keys.push(["Esc",t.less]);
      return view;
    }
    if (u.api.has("listDocuments")) keys.push(["l",t.list]);
    if (!doc) { rows.push([dim(u.doc?t.loading:t.emptyDoc)]);return view; }
    const omitted=this.items.filter(x=>x.omitted).length;
    const counts=Object.entries(doc.labels as Record<string,number>).filter(([k,n])=>k!=="rejected" && n>0).map(([k,n])=>n+" "+lookup(t.labels,k));
    counts.push(t.omittedCount(this.total>1?doc.labels.rejected:omitted));
    rows.push(...para(counts.join("   "),w,dim));
    if (this.total>1) {
      rows.push(...para(this.section+1+" / "+this.total+"  "+clean(doc.sections[this.section].title)+"   ·   "+t.omittedCount(omitted),w,bold));
      if (this.section>0) keys.push(["[",t.previousSection]);
      if (this.section+1<this.total) keys.push(["]",t.nextSection]);
    }
    for (const o of doc.releaseBlockers) rows.push(...para(t.blocked+" · "+obligations(o),w,warn));
    const out=doc.output;
    if (out.state==="modified") {
      rows.push(...para(t.modified,w,warn));
      for (const p of out.modified) rows.push(...para(clean(p,"verbatim"),w));
    } else if (out.state==="stale") {
      rows.push(...para(t.stale+(out.outdated.length?"  "+out.outdated.length+" "+t.changes:""),w,warn));
      if (out.outdated.length&&u.api.has("getClaim")) keys.push(["h",t.changesKey]);
    } else if (out.profile==="release") rows.push([dim(t.signedFiles)]);
    if (this.job) rows.push(...para(jobLine(this.job),w,dim));
    rows.push([]);
    if (!this.items.length) rows.push([dim(u.api.has("renderDocument")?t.noText:t.unavailable)]);
    const wide=w>=94;
    if (wide&&this.items.length) rows.push([...pane(t.draft,w-29,true),"   ",...pane(t.notes,26)],[]);
    this.items.forEach(({c,heading,omitted},i)=>{
      if (this.selected===i) view.focus=rows.length;
      const aside=(heading?t.title+" ":"")+note(c);
      rows.push(...claimRows(c,w,{heading:!!heading,selected:this.selected===i,omitted:!!omitted,aside}));
      if (wide||heading) rows.push([]);
    });
    if (this.items.length) {
      keys.unshift(["↑↓",t.move]);
      if(u.api.has("getClaim")) keys.splice(1,0,["Enter",t.open]);
    }
    if (u.api.has("listClaims")) keys.push(["v",t.leftOut]);
    if (u.api.has("listQueue")) keys.push(["3",t.queue]);
    if (u.api.can("startAudit")) keys.push(["a",t.audit]);
    if (u.api.can("startBuild")&&this.buildAllowed(u)) keys.push(["b",t.build]);
    if (u.api.can("selectBranch")&&doc.branches.length>1) keys.push(["f",t.branches]);
    return view;
  }
  buildAllowed(u:UI) {
    return !(this.doc.output.profile==="release" && this.doc.output.state==="current") && !u.project.jobs?.some((j:any)=>j.document===u.doc&&j.kind==="release_finish");
  }
  async key(u:UI,k:string) {
    const delta=k==="up"?-1:k==="down"?1:0;
    if (this.list) {
      const entry=this.entries[this.index];
      if (delta) this.index=Math.max(0,Math.min(this.entries.length-1,this.index+delta));
      else if (k==="esc") {this.list="";u.reset();u.refresh();}
      else if(k==="enter"&&entry) {
        if(this.list==="list") {u.doc=entry.document;u.go(2);}
        else if(this.list==="removed"||this.list==="changes") u.go(3,{claim:entry.claim,from:2});
        else if(u.api.can("selectBranch")) {
          const expected=this.doc.branch;
          u.confirm(t.branchPrompt(entry.branch),t.switch,async key=>{
            await u.command("selectBranch",docPath(u)+"/branch",{branch:entry.branch,expected},key);u.go(2);
          });
        }
      } else return false;
      return true;
    }
    if(k==="h"&&this.doc?.output?.outdated?.length&&u.api.has("getClaim")){
      this.list="changes"; this.entries=[]; this.index=0; u.reset(); await this.refresh(u); return true;
    }
    if ((k==="l"&&u.api.has("listDocuments"))||(k==="v"&&this.doc&&u.api.has("listClaims"))||(k==="f"&&this.doc?.branches.length>1&&u.api.can("selectBranch"))) {
      this.list=k==="l"?"list":k==="v"?"removed":"branches"; this.entries=[]; this.index=0; u.reset(); await this.refresh(u);return true;
    }
    if (!this.doc) return false;
    if (delta) this.selected=Math.max(0,Math.min(this.items.length-1,this.selected+delta));
    else if (k==="enter"&&this.items[this.selected]?.omitted&&u.api.has("listClaims")) {
      const id=this.items[this.selected]!.c.claim;
      await this.key(u,"v");
      this.index=Math.max(0,this.entries.findIndex(c=>c.claim===id));
    } else if (k==="enter"&&this.items[this.selected]&&u.api.has("getClaim")) u.go(3,{claim:this.items[this.selected]!.c.claim,from:2});
    else if ((k==="]"&&this.section<this.total-1)||(k==="["&&this.section>0)) {
      this.section+=k==="]"?1:-1;this.items=[];u.reset();await this.refresh(u);
    } else if (k==="a"&&u.api.can("startAudit")) {
      u.confirm(t.auditPrompt(this.doc.title),t.audit,async key=>{ this.job=(await u.command("startAudit",docPath(u)+"/audit",{},key)).job; });
    } else if(k==="b"&&u.api.can("startBuild")&&this.buildAllowed(u)) {
      const output=this.doc.output, path=docPath(u), hash=this.doc.documentHash;
      const modified=output.state==="modified";
      const lines=[output.profile==="release"?t.replaceSigned:"",modified?t.replace:"",t.buildPrompt(this.doc.title)];
      u.confirm(lines.filter(Boolean).join(" "),t.build,async key=>{
        const current=await u.api.get(path);
        if(current.documentHash!==hash||JSON.stringify(current.output)!==JSON.stringify(output)||!this.buildAllowed(u)){
          u.note(t.buildChanged);u.refresh();return;
        }
        this.job=(await u.command("startBuild",path+"/build",{targets:["review","clean"],pdf:true,...(modified?{replaceModified:true}:{})},key)).job;
      });
    } else return false;
    return true;
  }
}

