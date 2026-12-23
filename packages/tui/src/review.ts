// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from "node:crypto";
import { claimRows, docPath, flatten, label, lookup, note, pages, reason, sentence, tag, words } from "./document.ts";
import { clean, markedLines } from "./text.ts";
import { accent, bad, beside, tiles, bold, dim, enc, pane, para, short, warn, type Hint, type Row, type Screen, type UI, type View } from "./ui.ts";
import { reviewCopy as t } from "./copy.ts";

const actions:Record<string,string>={s:"sign",u:"accept_unverified",o:"override",r:"request_revision",x:"reject",d:"retract"};
const approval=(d:string)=>["sign","accept_unverified","override"].includes(d);
const seq=(x:any)=>parseInt(x?.cursor,10);
const ref=(c:any)=>clean(c.handle)+" v"+c.version;
const same=(a:any,b:any)=>a && b && a.claim===b.claim && a.version===b.version && a.basis===b.basis;
const allowed=(item:any,d:string)=>item?.allowedActions?.find((a:any)=>a.decision===d);
const blind=(item:any)=>item?.kind==="sample"||item?.sampled;
const requestPath="/v1/human/decisions";

function phrase(a:any) {
  const id=a.decision==="sign"?a.meaning:a.decision;
  if (Object.hasOwn(t.decisions,id) && id) return t.decisions[id as keyof typeof t.decisions]!;
  return [t.unclearMeaning+" "+clean(String(id)),t.unclearMeaning,t.unclearMeaning+" "+clean(String(id))];
}
export function actor(d:any) {
  return [d.received?t.received:"",d.by?.display??d.by?.username,d.at,d.decision?words(d.decision):"",d.check?reason(d.check):"",d.source,d.reason,d.comment].filter(Boolean).join(" · ");
}
export function verdict(v:any) {
  if (!v) return t.missing;
  return [v.identity?.model, v.identity?.family,lookup(t.results,v.state??v.verdict,t.missing),
    v.reason?reason(v.reason):"",v.issue&&v.issue!=="none"?t.issue+" "+lookup(t.issues,v.issue,t.issues.other)+".":"",
    v.others?v.others+" "+t.others:""].filter(Boolean).join(" · ");
}
export function decision(c:any,item:any,a:any,why="",comment="") {
  const obj:any={decision:a.decision,claim:c.claim,version:c.version};
  if (item?.item) obj.item=item.item;
  if (c.decision?.event) obj.replaces=c.decision.event;
  if (approval(a.decision)) {
    obj.basis=c.basis;
    if (a.against) obj.against=a.against;
    if (why.trim()) obj.reason=why;
  }
  if (a.decision==="override") {obj.source=a.source; obj.check=a.check;}
  else if (comment) obj.comment=comment;
  return obj;
}
function facts(c:any,w:number): Row[] {
  const v=c.vector;
  const {binding: wording}=v??{};
  const lines:string[]=[];
  for (const a of c.evidence??[]) {
    const s=a.source, i=s.integrity;
    if (a.quote) lines.push(t.quote+"  “"+clean(a.quote,"verbatim")+"”");
    if(a.anchor) lines.push(t.anchor+"  "+clean(a.anchor));
    lines.push([s.title,s.year,words(s.access)].filter(Boolean).join(" · "),
      t.readAs+"  "+(s.readAs??t.unknown)+" · "+t.identity+"  "+verdict(s.identity),
      t.retraction+"  "+[i?.state==="clean"?t.notice:i?.state==="unknown"?t.missing:words(i?.state??t.missing),i?.checkedAt,i?.registries?.join(", ")].filter(Boolean).join(" · "));
  }
  lines.push(t.wording+"  "+verdict(wording),t.source+"  "+(v?.source?.map((s:any)=>reason(s.code)+" · "+verdict(s)).join(", ")||t.missing),
    t.checker+"  "+verdict(v?.checker),t.auditor+"  "+verdict(v?.auditor),t.human+"  "+(v?.human?actor(v.human):t.missing),
    t.flags+"  "+(c.flags?.map(words).join(", ")||t.none),t.versions);
  for (const version of c.versions??[]) {
    lines.push("v"+version.version+"  "+label(version)+"  "+sentence(version));
    for(const check of version.checks) lines.push("  "+[reason(check.code),verdict(check),check.counts?t.count:""].filter(Boolean).join(" · "));
    if (version.decision) lines.push(actor(version.decision));
  }
  lines.push(t.attempts+"  "+(c.attempts?c.attempts.failed+"/"+c.attempts.limit:t.unknown));
  return lines.flatMap(s=>para(s,w));
}
function queueRows(entries:any[],current:number,w:number,marked:Map<string,any>,compact=false) {
  const rows:Row[]=[];
  let focus=0;
  const first=compact?Math.max(0,current-1):0;
  for (const [i,item] of entries.entries()) {
    if (i<first||compact&&i>=first+3) continue;
    if (i===current) focus=rows.length;
    const c=item.claim, isGroup=item.group, masked=blind(item);
    const desc=isGroup?t.authorGroup(isGroup):c?sentence(c,masked).replaceAll("\n"," "):clean(item.source?.title??t.unknown);
    const kind=masked?t.sample:isGroup?t.noSource:lookup(t.itemKinds,item.kind,t.unknown);
    const left=label(c??{},masked).split(/ (?=by |unverified$)/);
    const index=i===current?accent("› "):"  ";
    const mark=marked.has(c?.claim)?t.marked+" · ":"";
    rows.push(...beside([[index,tag(c??{},masked,left[0])],["  ",tag(c??{},masked,left[1]??"")]],14,[
      [dim("│ "),i===current?bold(short(mark+desc,w-16)):short(mark+desc,w-16)],
      [dim("│ "+short(kind,w-16))]
    ]),[]);
  }
  return {rows,focus};
}
function evidenceRows(c:any,f:any,w:number):Row[] {
  if (!f) return [[bad(t.unreadable)]];
  const span=c.span?[c.span]:[];
  const context=(n:any)=>para(clean(n.text,"verbatim",true),w);
  const lines=markedLines(f.text,span,w,"verbatim").map(line=>line.map(({text,marked})=>({text,bold:marked,underline:marked})));
  return [...f.before.flatMap(context),...lines,...f.after.flatMap(context)];
}

export class Review implements Screen {
  items:any[]=[];
  all:any[]=[];
  index=0;
  current:any;
  item:any;
  fragments=new Map<string,any>();
  changed=false;
  details=false;
  comment="";
  previous:any;
  author:any[]=[];
  pos=0;
  context:any[]=[];
  marks=new Map<string,any>();
  refusals=new Map<string,any>();
  batch="";
  pending=new Set<string>();
  generation=0;
  opening?:{id:string;seq:number};
  markedVersion(item:any) {
    const old=this.marks.get(item.claim.claim);
    return old && !old.changed && old.item===item.item && same(old.claim,item.claim) &&
      JSON.stringify(allowed(old,"sign"))===JSON.stringify(allowed(item,"sign"));
  }
  target:any;
  enter(u:UI) {
    this.generation++;
    this.items=[];this.all=[];this.index=0;this.target=u.target;this.close(u);
    this.refusals.clear();
  }
  close(u:UI) {
    this.current=this.item=this.previous=undefined; this.fragments.clear();this.comment="";
    this.changed=this.details=false;this.author=[];this.marks.clear();this.batch="";this.pos=0;
    u.reset();
  }
  get entry(){return this.author[this.pos]??this.item;}
  get claim(){return this.author[this.pos]?.claim??this.current;}
  get invalid(){return !!(this.entry?.changed||this.changed);}
  async refresh(u:UI) {
    const token=this.generation;
    const path="/v1/queue"+(u.doc?"?document="+enc(u.doc):"");
    const all=u.api.has("listQueue")?await pages(u,path):[];
    if(token!==this.generation||u.page!==3)return;
    this.all=all;
    const group=all.filter(i=>i.kind==="authorial");
    this.items=all.flatMap(i=>i.kind==="authorial"?(i===group[0]?[{...i,group:group.length}]:[]):[i]);
    const idx=this.items.findIndex(i=>i.item===this.item?.item);
    this.index=idx>=0?idx:Math.max(0,Math.min(this.index,this.items.length-1));
    if (this.target?.authorial||this.target?.claim) {
      const target=this.target;
      this.target=null;
      const i=all.find(x=>target.authorial?x.kind==="authorial":x.claim?.claim===target.claim);
      if (i?.kind==="authorial") await this.openGroup(u,target.claim);
      else if(target.sample && (!i || !blind(i))) u.note(t.changed);
      else if(target.claim) await this.open(u,i??{kind:target.sample?"sample":"",claim:{claim:target.claim}});
      return;
    }
    for (const entry of [...this.author,...this.refusals.values()]) {
      if (this.pending.has(entry.claim.claim)) continue;
      const now=all.find(i=>i.item===entry.item);
      if(!same(now?.claim,entry.claim)) this.invalidate(u,entry);
    }
    if (this.current && !this.pending.has(this.current.claim)&&!this.changed) {
      const old=this.current;
      const fresh=await u.api.get("/v1/claims/"+enc(old.claim));
      if (this.current===old && seq(fresh)>=seq(old) && (!same(fresh,old)||JSON.stringify(old.allowedActions)!==JSON.stringify(fresh.allowedActions))) this.invalidate(u,this.item);
    }
  }
  invalidate(u:UI,i:any) {
    if(i.changed)return;
    i.changed=true;
    const id=i.claim.claim;
    this.marks.delete(id);
    if(this.refusals.delete(id)) this.batch="";
    if (i===this.item) this.changed=true;
    u.cancel(t.changed);
    u.draw();
  }
  event(u:UI,event:string,data:any) {
    if(event!=="ledger")return;
    if(this.opening && (data.affected?.more || data.affected?.claims?.some((c:any)=>c.claim===this.opening!.id) ||
      data.data?.claim===this.opening.id))this.opening.seq=data.seq;
    for(const i of [this.item,...this.author,...this.refusals.values()]){
      if(!i?.claim) continue;
      const id=i.claim.claim;
      if(this.pending.has(id) || data.seq<=seq(i.claim))continue;
      if(data.affected?.more || data.affected?.claims?.some((c:any)=>c.claim===id) ||
         (["claim.revised","claim.retracted"].includes(data.type)&&data.data?.claim===id)) this.invalidate(u,i);
    }
  }
  async openGroup(u:UI,selected?:string) {
    if (!u.doc||!u.api.has("renderDocument")||!u.api.has("listQueue")) return;
    const token=++this.generation;
    const [entries,model]=await Promise.all([pages(u,"/v1/queue?document="+enc(u.doc)+"&kind=authorial"),u.api.get(docPath(u)+"/render?view=terminal")]);
    if(token!==this.generation||u.page!==3)return;
    const sections=model.sections.map((s:any)=>s.section);
    this.context=flatten(model.sections).filter(x=>!x.omitted).map(x=>x.c);
    const rank=(c:any)=>[sections.indexOf(c.section),c.slot==="heading"?0:1,c.paragraph,c.ord];
    this.author=entries.filter(i=>i.kind==="authorial"&&i.claim).map(i=>({...i,claim:{...i.claim,cursor:model.cursor}})).sort((a,b)=>{
      const l=rank(a.claim),r=rank(b.claim);
      return l[0]-r[0]||l[1]-r[1]||l[2]-r[2]||l[3]-r[3];
    });
    // A mark is an approval of the exact item shown, even across a missed event.
    for(const id of this.marks.keys()){
      const current=this.author.find(i=>i.claim.claim===id);
      if(!current||!this.markedVersion(current))this.marks.delete(id);
    }
    this.pos=Math.max(0,this.author.findIndex(i=>i.claim.claim===selected));
    for(const i of this.author) {
      const shown=this.context.find(c=>c.claim===i.claim.claim);
      if(shown&&!same(shown,i.claim)) this.invalidate(u,i);
    }
    u.reset();
  }
  async open(u:UI,item:any) {
    if (!item?.claim || !u.api.has("getClaim"))return;
    const token=++this.generation;
    const opening=this.opening={id:item.claim.claim,seq:-1};
    const c=await u.api.get("/v1/claims/"+enc(item.claim.claim));
    const fragments=new Map<string,any>();
    await Promise.all(c.evidence.map(async (e:any)=>{
      if (!u.api.has("getFragment")) return;
      try {
        const f=await u.api.get("/v1/fragments/"+enc(e.fragment)+"?context=1");
        if (f.fragment===e.fragment && f.source===e.source.source) fragments.set(e.fragment,f);
      } catch (error) {u.error(error);}
    }));
    if (token!==this.generation||u.page!==3)return;
    delete this.opening;
    this.current=c;
    this.fragments=fragments;
    this.item={...item,claim:c,allowedActions:c.allowedActions,changed:false};
    this.changed=this.details=false;this.comment="";
    if(item.item&&same(c,item.claim)) this.item.allowedActions=c.allowedActions.filter((a:any)=>!item.allowedActions || item.allowedActions.some((b:any)=>
      a.decision===b.decision&&a.meaning===b.meaning&&a.against===b.against&&a.source===b.source&&a.check===b.check&&a.reasonRequired===b.reasonRequired));
    // The detail request can already include changes since the queue was read.
    // Bind the first display to the fresh detail response. Later changes require a key.
    if (opening.seq>seq(c)||item.claim.claim!==c.claim) this.invalidate(u,this.item);
    const index=this.items.findIndex(i=>i.item===item.item);
    if (index>=0) this.index=index;
    u.reset();
  }
  readable() {
    return !this.claim?.evidence?.some((e:any)=>!this.fragments.has(e.fragment));
  }
  actions(u:UI):any[] {
    if(!this.claim || this.invalid || !u.api.can("recordDecisions") || this.details || this.pending.size) return [];
    return (this.entry.allowedActions??[]).filter((a:any)=>{
      if (approval(a.decision)&&(!this.readable()||!this.claim.basis)) return false;
      if (blind(this.entry)&&a.decision==="sign"&&a.meaning!=="confirms_support") return false;
      if (this.author.length && (!["sign","request_revision","retract"].includes(a.decision) ||
          (a.decision==="sign" && (a.meaning!=="vouches_for_sentence"||a.reasonRequired||a.against))))return false;
      if (a.meaning==="overrules_auditor" && (blind(this.item)||!a.against||this.claim.vector?.auditor?.check!==a.against))return false;
      return true;
    });
  }
  authorView(u:UI):Row[] {
    const c=this.claim;
    const w=u.width;
    const n=this.context.findIndex(x=>x.claim===c.claim);
    const rows:Row[]=[[bold((this.pos+1)+" / "+this.author.length+"   "+this.marks.size+" "+t.marked)],...para(t.authorHeading,w),...(this.marks.size?[]:para(t.markHelp,w,dim)),[]];
    if(n>0)rows.push(...claimRows(this.context[n-1],w,{muted:true}),[]);
    rows.push(...claimRows(c,w,{selected:true,heading:c.slot==="heading"}));
    if(n>=0&&n+1<this.context.length) rows.push([],...claimRows(this.context[n+1],w,{muted:true}));
    if(this.marks.size) rows.push([],...para(t.authorPrompt(this.marks.size,this.author.length-this.marks.size),w,bold));
    return rows;
  }
  claimView(u:UI):Row[] {
    const c=this.current;
    const masked=blind(this.item);
    const side=u.width>=101&&this.items.length?32:0,w=u.width-(side||16);
    const gap:Row[]=u.width>=98?[[]]:[];
    const rows:Row[]=[];
    const title=bold(t.sentence+" "+ref(c));
    rows.push(side?[tag(c,masked),dim(" │ "),title]:[title]);
    if(this.previous&&!masked) rows.push(...para(t.from+"  "+label(this.previous)+" · "+sentence(this.previous),w,dim));
    if (this.details&&!masked) rows.push(...facts(c,w));
    else {
      const sign=allowed(this.item,"sign");
      if (c.premises.length) {
        rows.push(pane(t.premises,w));
        for (const p of c.premises) rows.push(...claimRows(p,w,{blind:masked}));
      }
      const split=w>=60 && c.evidence.length>0;
      const left=split?Math.max(27,Math.floor(w*0.41)):w, right=split?w-left-3:w;
      const draft=[pane(c.premises.length?t.conclusion:t.context,left,true),...gap,...para(sentence(c,masked),left,bold)];
      const sources:Row[]=[];
      for (const e of c.evidence) {
        const f=this.fragments.get(e.fragment);
        const head=[t.passage,e.section,e.page?t.page+" "+e.page:""].filter(Boolean).join(" · ");
        sources.push(pane(short(clean(head),right-2),right),...gap,...evidenceRows(e,f,right));
      }
      if (split) rows.push(...gap,...tiles(draft,left,sources));
      else rows.push(...draft,...sources);
      for (const e of c.evidence) {
        const s=e.source;
        rows.push(...gap,...para(s.title+(s.year?" ("+s.year+")":""),w,dim));
      }
      for (const run of c.runs??[]) rows.push(...para([run.command,t.exit+" "+(run.exit??t.unknown),t.offset+" "+run.offset].join(" · "),w));
      if(!masked) {
        if(c.decision) rows.push(...para(actor(c.decision),w));
        if(c.label==="pending")rows.push(...para(note(c),w,warn));
        if(c.vector?.auditor) {
          const v=c.vector.auditor;
          rows.push(...gap, [v.state==="fail"?bad(t.auditor):bold(t.auditor),dim("  "+clean(v.identity?.model??t.unknown))],
            ...para(v.state==="fail"&&v.reason?[reason(v.reason),v.issue&&v.issue!=="none"?t.issue+" "+lookup(t.issues,v.issue,t.issues.other)+".":""].filter(Boolean).join(" "):verdict({...v,identity:undefined}),w,v.state==="fail"?warn:dim));
        }
      }
      if(sign) {
        rows.push(...gap,...para(masked?t.verifySample:phrase(sign)[0]!,w,bold));
        if(!masked&&sign.meaning==="overrules_auditor") rows.push(...para(t.overrule,w,dim));
      }
    }
    if(!side) {
      const margin=label(c,masked).split(/ (?=by |unverified$)/).map(s=>["  ",tag(c,masked,s)]);
      return beside(margin,14,rows.map(row=>[dim("│ "),...row]));
    }
    const list=[pane(t.items,side-3),[],...queueRows(this.items,this.index,side-3,this.refusals,true).rows];
    return tiles(list,side-3,rows);
  }

  view(u:UI):View {
    const rows:Row[]=[], keys:Hint[]=[];
    const result:View={title:t.queueHeading,rows,keys};
    if(this.batch){
      rows.push(...para(this.refusals.size+" · "+phrase({decision:this.batch})[2]+" "+t.remembered,u.width,bold));
      for (const i of this.refusals.values()) rows.push([],...claimRows(i.claim,u.width,{blind:blind(i)}));
      if(u.seen&&u.api.can("recordDecisions")) keys.push(["Enter",phrase({decision:this.batch})[1]!]);
      keys.push(["Esc",t.less]);return result;
    }
    if(!this.claim) {
      const q=queueRows(this.items,this.index,u.width,this.refusals);
      rows.push(...q.rows);result.focus=q.focus;
      if (!this.items.length) rows.push([dim(t.emptyQueue)]);
      else {
        keys.push(["↑↓",t.move]);
        const selected=this.items[this.index];
        if (selected?.group?u.api.has("renderDocument"):selected?.claim&&u.api.has("getClaim")) keys.push(["Enter",t.choose]);
      }
      if (this.refusals.size&&u.api.can("recordDecisions")) {
        rows.push([bold(this.refusals.size+" "+t.marked)]);
        for (const k of ["x","d","r"]) if(this.refusalAllowed(actions[k]!)) keys.push([k,phrase({decision:actions[k]})[1]!]);
      }
      if (u.api.can("changeGlossary")) keys.push(["g",t.glossary]);
      return result;
    }
    rows.push(...(this.author.length?this.authorView(u):this.claimView(u)));
    if (this.invalid) {
      rows.unshift(...para(this.author.length?t.authorChanged:t.changed,u.width,bad));
      keys.push(["l",t.reload]);
    } else if (!this.details) {
      const choices=this.actions(u);
      if(this.author.length)keys.push(["←→",t.move]);
      if (this.comment)rows.push(...para(t.comment+"  "+this.comment,u.width,dim));
      if (!u.seen && choices.some(a=>approval(a.decision)))result.readToEnd=()=>t.readEnd;
      for(const a of choices) {
        const k=Object.keys(actions).find(x=>actions[x]===a.decision);
        if(!k||(!u.seen&&approval(a.decision))) continue;
        const hint=k==="s"&&this.author.length?this.marks.has(this.claim.claim)?t.unmark:t.mark:
          this.author.length&&k==="r"?t.needsSource:phrase(a)[1]!;
        keys.push([k,hint]);
      }
      if(this.marks.size&&u.api.can("recordDecisions")&&u.seen)keys.push(["Enter",t.sendMarks]);
      if (!blind(this.entry)&&u.api.can("editClaim")&&(!this.author.length||u.api.has("getClaim"))) keys.push(["e",t.edit]);
      if(!this.author.length&&choices.some(a=>a.decision!=="override"))keys.push(["c",t.comment]);
      if(!this.author.length&&u.seen&&choices.some(a=>!approval(a.decision))) keys.push(["Space",this.refusals.has(this.claim.claim)?t.unmark:t.batch]);
    }
    if(!this.author.length&&!blind(this.entry)&&!this.details) keys.push(["v",t.details]);
    keys.push(["Esc",t.less]);return result;
  }
  async after(u:UI) {
    this.close(u);
    await this.refresh(u);
    if (u.target?.from && (u.target.claim || u.target.authorial)) {u.go(u.target.from);return;}
    const next=this.items[this.index];
    if(next?.group)await this.openGroup(u);
    else if (next)await this.open(u,next);
  }
  async sendMarked(u:UI,key:string) {
    const entries=this.author.filter(i=>this.marks.has(i.claim.claim));
    const keys=entries.map((_,i)=>i?randomUUID():key);
    let n=0,failed=0,uncertain=0;
    for(const [i,item] of entries.entries()) {
      const c=item.claim;
      const action=allowed(item,"sign");
      if (!u.api.can("recordDecisions")||u.page!==3)break;
      if (!action||action.meaning!=="vouches_for_sentence"||action.against||action.reasonRequired||item.changed||!this.markedVersion(item)) {this.marks.delete(c.claim);continue;}
      this.pending.add(c.claim);
      try {
        await u.command("recordDecisions",requestPath,{decisions:[decision(c,item,action)]},keys[i]!);
        this.marks.delete(c.claim);
        this.author=this.author.filter(x=>x!==item);
        n++;
      } catch (e:any) {
        this.marks.delete(c.claim);
        if (e.code==="unclear") {uncertain++;item.changed=true;break;}
        failed++;
        item.changed=true;
        if (e.code!=="decision_conflict")break;
      } finally {this.pending.delete(c.claim);}
    }
    this.pos=0;
    if (!this.author.length) await this.after(u);
    else if(failed && u.api.state==="live") await this.openGroup(u);
    u.note(t.numbers(n,uncertain,entries.length-n-failed-uncertain,failed));
    u.reset();
  }
  refusalAllowed(d:string) {
    return [...this.refusals.values()].every(item=>allowed(item,d)&&!item.changed);
  }
  async sendBatch(u:UI,key:string) {
    const list=[...this.refusals.values()];
    if(!this.batch||!list.length||!this.refusalAllowed(this.batch)) return;
    const decisions=list.map(i=>decision(i.claim,i,allowed(i,this.batch)));
    this.batch="";
    try {
      const r=await u.command("recordDecisions",requestPath,{decisions},key);
      this.refusals.clear();
      if(r.delivery)u.note(lookup(t.delivery,r.delivery));
    } catch(e:any) {
      for(const c of e.details?.conflicts??[]) this.refusals.delete(list[c.index]?.claim.claim);
      throw e;
    } finally {u.reset();u.refresh();}
  }
  async sendOne(u:UI,a:any,key:string,why:string) {
    const c=this.claim,item=this.entry;
    if (!c||!this.actions(u).includes(a))return;
    if (a.reasonRequired&&!why.trim() || a.meaning==="overrules_auditor"&&!why.trim())return;
    this.pending.add(c.claim);
    try {
      const reply=await u.command("recordDecisions",requestPath,{decisions:[decision(c,item,a,why,this.comment)]},key);
      this.refusals.delete(c.claim);
      if (this.author.length) {
        this.marks.delete(c.claim);
        this.author=this.author.filter(i=>i!==item);
        this.pos=Math.min(this.pos,this.author.length-1);
        u.reset();
      }
      if (!this.author.length) await this.after(u);
      if(reply.delivery) u.note(lookup(t.delivery,reply.delivery));
    } catch(e:any) {
      const code=e.details?.conflicts?.[0]?.code??e.code;
      if(Object.hasOwn(t.conflict,code)) {
        if(code==="claim_not_active") await this.after(u);
        else if(this.author.length) await this.openGroup(u,c.claim);
        else {
          await this.refresh(u);
          await this.open(u,this.all.find(i=>i.claim?.claim===c.claim)??{claim:{claim:c.claim},kind:item.kind});
          this.previous=c;
        }
        u.note(lookup(t.conflict,code));
      } else throw e;
    } finally {this.pending.delete(c.claim);}
  }
  async edit(u:UI) {
    const c=this.claim.cm?this.claim:await u.api.get("/v1/claims/"+enc(this.claim.claim));
    if(!same(c,this.claim)) {this.invalidate(u,this.entry);return;}
    const prompt=(line:string,cm:string)=>u.confirm(line,t.saveEdit,async (key,text)=>{
      if(this.invalid||!same(this.claim,c))return;
      try {
        await u.command("editClaim","/v1/claims/"+enc(c.claim),{version:c.version,cm:text},key,"PATCH");
        this.close(u);u.refresh();
      } catch(e:any) {
        if(e.code==="claim_checks_failed") prompt(e.details.problems.map((p:any)=>reason(p.reason)).join(" ")+" "+t.editPrompt,text);
        else throw e;
      }
    },{required:true,input:cm});
    prompt(ref(c)+" · "+t.editPrompt,c.cm);
  }
  async key(u:UI,k:string) {
    if (this.batch) {
      if(k==="esc") {this.batch="";u.reset();}
      else if(k==="enter"&&u.seen&&u.api.can("recordDecisions")) u.submit(key=>this.sendBatch(u,key));
      else return false;
      return true;
    }
    if(!this.claim) {
      if(k==="up"||k==="down") this.index=Math.max(0,Math.min(this.items.length-1,this.index+(k==="down"?1:-1)));
      else if(k==="enter"&&this.items[this.index]) {
        const item=this.items[this.index];
        if (item.group)await this.openGroup(u);
        else await this.open(u,item);
      } else if(k==="g"&&u.api.can("changeGlossary")) {
        u.confirm(t.glossaryPrompt,t.glossary,async(key,term)=>{await u.command("changeGlossary","/v1/glossary",{add:[term]},key);},{input:"",required:true});
      } else if (this.refusals.size&&["x","r","d"].includes(k)&&u.api.can("recordDecisions")&&this.refusalAllowed(actions[k]!)) {
        this.batch=actions[k]!;u.reset();
      } else return false;
      return true;
    }
    if(k==="esc"){
      if(this.details) {this.details=false;u.reset();}
      else if(u.target?.from && (u.target.claim || u.target.authorial))u.go(u.target.from);
      else {this.close(u);u.refresh();}
      return true;
    }
    if(k==="v"&&!blind(this.entry)&&!this.author.length) {this.details=!this.details;u.reset();return true;}
    if(this.details)return false;
    if(this.author.length&&(k==="left"||k==="right")) {
      this.pos=Math.max(0,Math.min(this.author.length-1,this.pos+(k==="right"?1:-1)));u.reset();return true;
    }
    if(this.invalid){
      if(k!=="l")return false;
      const id=this.claim.claim;
      if(this.author.length)await this.openGroup(u,id);
      else {this.previous=this.current;await this.open(u,this.all.find(x=>x.claim?.claim===id)??{kind:this.item.kind,claim:{claim:id}});}
      return true;
    }
    if(k==="e"&&!blind(this.entry)&&u.api.can("editClaim")&&(this.claim.cm||u.api.has("getClaim"))) {await this.edit(u);return true;}
    const choices=this.actions(u);
    if(!choices.length)return false;
    if(k==="enter"&&this.marks.size&&u.seen) {u.submit(key=>this.sendMarked(u,key));return true;}
    if(k==="c"&&!this.author.length&&choices.some(a=>a.decision!=="override")) {
      u.ask(t.commentPrompt,t.save,this.comment,text=>{this.comment=text;});return true;
    }
    if(k==="space"&&!this.author.length&&u.seen&&choices.some(a=>!approval(a.decision))) {
      const id=this.claim.claim;
      if(this.refusals.has(id))this.refusals.delete(id);
      else if(this.refusals.size<u.api.capabilities.limits.decisionsPerRequest)this.refusals.set(id,this.item);
      else u.note(t.marked+" · "+this.refusals.size);
      return true;
    }
    const a=choices.find(x=>x.decision===actions[k]);
    if(!a)return false;
    if(approval(a.decision)&&!u.seen) {u.note(t.readEnd);return true;}
    if(k==="s"&&this.author.length) {
      const id=this.claim.claim;
      if(this.marks.has(id)) this.marks.delete(id);
      else {
        this.marks.set(id,this.entry);
        if(this.pos<this.author.length-1)this.pos++;
      }
      u.reset();return true;
    }
    const [,verb,line]=phrase(a);
    const prompt=[ref(this.claim)+" ·",line,a.check?reason(a.check):"",a.source,this.claim.decision?t.replaceDecision:"",t.remembered];
    const needsReason=a.reasonRequired||a.meaning==="overrules_auditor"||a.decision==="override";
    if(needsReason)prompt.push(t.reason);
    const v=this.claim.vector?.auditor;
    const audit=a.meaning==="overrules_auditor"?t.auditor+"  "+[v.identity?.model,reason(v.reason),v.issue&&v.issue!=="none"?t.issue+" "+lookup(t.issues,v.issue,t.issues.other)+".":""].filter(Boolean).join(" · ")+"\n":"";
    u.confirm(audit+prompt.filter(Boolean).join(" "),verb!,async(key,why)=>this.sendOne(u,a,key,why),needsReason?{input:"",required:true,fresh:true}:{});
    return true;
  }
}

