// SPDX-License-Identifier: AGPL-3.0-only
import { Connection } from "./connection.ts";
import { type Hint, type Row, type Screen, type UI, type View, type Input, accent, bold, dim, pane, para, short, size, warn, pad } from "./ui.ts";
import { clean, width, wrap } from "./text.ts";
import { copy as t } from "./copy.ts";
import { Session } from "./session.ts";
import { Review } from "./review.ts";
import { Document } from "./document.ts";
import { Release } from "./release.ts";
import { Sources } from "./sources.ts";
import { Workspace, Bibliography } from "./files.ts";
import { Settings } from "./settings.ts";

const screens = () => [new Session(),new Document(),new Review(),new Sources(),new Release(),new Workspace(),new Bibliography(),new Settings()];
const operations = ["getSession","getDocument","listQueue","listSources","startRelease","getWorkspace","checkBibliography","getProject"];
const now = () => new Date().toTimeString().slice(0,5);
const encode = encodeURIComponent;
const read = (s:unknown) => clean(String(s),"verbatim");
const explain = (e:any) => t.error[e?.code] ?? (e?.message && !e?.syscall ? clean(e.message) : t.problem);
type Prompt = Input & {line:string;verb:string;send:(key:string,text:string)=>Promise<unknown>; local?:boolean};
type Panel = "keys" | "error" | "jobs";
const restart = {run:["keraia","serve","--detach","--restart"], isLauncher:true};
const active = (j:any)=>["queued","running"].includes(j.state);
const gap = (w:number,l:Row,r:Row):Row=>[...pad(l,w-size(r)),...r];
function hints(keys:Hint[],w:number) {
  const rows:Row[]=[];
  let row:Row=[];
  for (const [key,label] of keys) {
    const pair=[accent(key)," "+short(clean(label),w-width(key)-1)];
    if(row.length && size(row)+size(pair)+3>w) { rows.push(row);row=[]; }
    if(row.length) row.push("   ");
    row.push(...pair);
  }
  if(row.length) rows.push(row);
  return rows;
}

export class App implements UI {
  api:Connection;
  page=1; doc=""; session=""; target:any;
  width=76; height=15; scroll=0; seen=false; locked=false; draft="";
  views:Screen[]=screens();
  private overlay:Panel|undefined;
  private prompt:Prompt|undefined;
  private previous = new Map<string,string>();
  private priorSettings:any;
  private action="";
  private since="";
  private hint="";
  private lastError:any;
  private issue:any;
  private jobIndex=0;
  private jobList=new Map<string,any>();
  private uncertain=new Map<string,string>();
  private progress:any;
  private activity:any;
  private document:any;
  private initialized=false;
  private defaultsShown=false;
  private busy=false;
  private fetching=false;
  private refreshTimer:ReturnType<typeof setTimeout>|undefined;
  private again=false;
  private closed=false;
  private moved=false;
  private focus=-1;
  private lastScroll=0;
  private lastInput="";
  private lastLines=0;
  private initiator="";
  private lastAt=0;
  private pendingPaint=true;
  private discardCode=false;
  private liveTimer:ReturnType<typeof setTimeout>|undefined;
  private epoch=0;
  private visible=new Set<number>();
  private paintedView:{start:number;end:number;total:number;epoch:number;main:boolean}|undefined;
  private paint:()=>void;
  private exit:()=>void;
  get screen(){return this.views[this.page-1]!;}
  get prompting(){return !!this.prompt;}
  get project(){return this.api.project;}
  constructor(root:string,paint:()=>void,exit:()=>void) {
    this.api=new Connection(root,(event,data)=>this.event(event,data));
    this.paint=paint;
    this.exit=exit;
  }
  close(){ this.closed=true;clearTimeout(this.refreshTimer);clearTimeout(this.liveTimer);this.api.close(); }
  draw(){ clearTimeout(this.liveTimer);this.liveTimer=undefined;if(!this.closed)this.paint(); }
  private barrier(){this.epoch++;this.pendingPaint=true;this.draw();}
  reset(){
    this.cancel();
    this.scroll=0;this.seen=false;this.focus=-1;this.moved=false;
    this.visible.clear();this.barrier();
  }
  note(s:string){this.hint=s;this.draw();}
  error(e:any){
    if(e?.code==="cancelled"||e?.code==="unclear")return;
    this.lastError=e;this.note(explain(e));
  }
  go(page:number,target?:any) {
    if(!this.hasPage(page)){this.note(t.unavailable);return;}
    this.page=page;this.target=target;this.locked=false;this.overlay=undefined;
    this.hint="";this.lastError=undefined;this.reset();
    this.screen.enter?.(this);
    this.refresh();
  }
  private hasPage(n:number){
    const op=operations[n-1];
    if(n===5)return this.api.has("getRelease")||this.api.has("startRelease");
    return !!op&&this.api.has(op);
  }
  private job(j:any) {
    if(j?.job && (this.jobList.get(j.job)?.revision??-1)<=j.revision){
      if(active(j))this.jobList.set(j.job,j);
      else this.jobList.delete(j.job);
    }
  }
  event(event:string,data:any){
    if(this.closed||event==="applied")return;
    if(event==="state"||event==="reset")this.screen.event?.(this,event,data);
    if(event==="state"){
      if(data==="offline"&&!this.since)this.since=now();
      if(data==="live")this.since="";
      if(!["live","launching","checking","loading"].includes(data)){
        if(this.prompt&&!this.prompt.local)this.cancel(this.draft&&!this.prompt.fresh?t.held:"");
        this.barrier();
      }
    } else if(event==="reset"){
      this.activity=this.document=undefined;this.jobList.clear();
      this.reset();
      if(data.reason!=="instance"){
        if(this.locked)this.discardCode=true;
        this.views=screens();this.locked=false;this.overlay=undefined;
        if(data.reason==="history"){
          this.initialized=false;this.session=this.doc="";this.page=1;this.target=undefined;
          this.uncertain.clear();this.previous.clear();this.note(t.historyChanged);
        }
      }
    } else if(event==="launcher"){
      this.priorSettings=this.issue?.details?.settings;
      this.issue=data;this.reset();
    } else if(event==="ready"){
      this.issue=undefined;this.progress=undefined;
      if(!this.initialized){
        this.initialized=true;
        const latest=(this.project.sessions??[]).toSorted((a:any,b:any)=>b.startedAt.localeCompare(a.startedAt))[0];
        this.session=latest?.session??"";this.doc=latest?.document??"";
        if(this.project.documents===0&&!latest)this.go(8,{first:true});
        else if(this.hasPage(1))this.go(1);
        else this.go(operations.findIndex((_,i)=>this.hasPage(i+1))+1);
      }
      if(!this.defaultsShown&&this.project.policy?.filledIn?.length){
        this.note(t.policy+" "+this.project.policy.filledIn.join(", "));this.defaultsShown=true;
      }
      this.refresh();
    } else if(event==="progress"&&data.done!=null)this.progress=data;
    else if(event==="busy")this.note(data);
    else if(event==="session"&&data.session===this.session)this.activity={...this.activity,...data};
    else if(event==="job"){this.job(data);if(!active(data))this.refresh();}
    else if(event==="settled"){
      const name=this.uncertain.get(data.key);
      this.uncertain.delete(data.key);
      if(name)this.note(name+" · "+(data.state==="recorded"?t.recorded:t.refused));
      this.refresh();
    } else if(event==="ledger")this.refresh();
    if(event!=="state"&&event!=="reset")this.screen.event?.(this,event,data);
    // While typing, paint incoming text with the next keystroke or after a short pause.
    if(event==="delta"){
      if(this.page!==1)return;
      if(this.prompt?.input!==undefined&&performance.now()-this.lastAt<110){
        if(!this.liveTimer)this.liveTimer=setTimeout(()=>{this.liveTimer=undefined;this.draw();},110);
        return;
      }
    }
    this.draw();
  }
  refresh(){
    if(this.closed||this.refreshTimer)return;
    if(this.fetching){this.again=true;return;}
    this.refreshTimer=setTimeout(()=>{
      this.refreshTimer=undefined;
      void this.reload();
    },100);
  }
  private async reload(){
    if(!this.project||!["live","read-only","behind"].includes(this.api.state))return;
    const screen=this.screen,session=this.session,doc=this.doc;
    this.fetching=true;
    const load=async()=>{
      const a=this.api;
      if(!doc&&this.project.documents&&a.has("listDocuments")){
        const list=await a.get("/v1/documents");
        if(!this.doc)this.doc=list.items[0]?.document??"";
      }
      if(a.has("listJobs")){
        const before=new Map(this.jobList);
        const {items}=await a.get("/v1/jobs");
        for(const [id,old] of before)if(this.jobList.get(id)===old&&!items.some((j:any)=>j.job===id))this.jobList.delete(id);
        for(const j of items)this.job(j);
      }
      if(session&&a.has("getSession")){
        const current=await a.get("/v1/sessions/"+encode(session));
        if(session===this.session)this.activity=current;
      }
      if(doc&&a.has("getDocument")&&this.project.documents){
        const current=await a.get("/v1/documents/"+encode(doc));
        if(doc===this.doc)this.document=current;
      }
    };
    try {
      await this.api.get("/v1/project");
      if(screen!==this.screen)return;
      await Promise.all([screen.refresh(this),load().catch(e=>{if(e?.code!=="not_found")this.error(e);})]);
    }catch(e){if(screen===this.screen)this.error(e);}
    finally{
      this.fetching=false;this.draw();
      if(this.again){this.again=false;this.refresh();}
    }
  }
  cancel(reason?:string){
    if(this.prompt){
      if(this.draft&&!this.prompt.fresh)this.previous.set(this.prompt.line,this.draft);
      this.draft="";this.prompt=undefined;this.barrier();
    }
    if(reason!==undefined)this.note(reason);
  }
  confirm(line:string,verb:string,send:Prompt["send"],opts:Input={}){
    this.initiator=this.lastInput;
    this.prompt={line,verb,send,...opts};
    this.draft=opts.input??"";
    this.hint="";this.barrier();
  }
  ask(line:string,verb:string,initial:string,apply:(value:string)=>unknown){
    this.confirm(line,verb,async(_,s)=>apply(s),{input:initial});
    this.prompt!.local=true;
  }
  submit(send:(key:string)=>Promise<void>){
    if(!this.busy&&!this.pendingPaint)void this.run(send);
  }
  private async run(send:Prompt["send"]){
    const form=this.prompt,value=this.draft;
    this.action=form?.verb??t.pages[this.page-1]??t.name;
    this.prompt=undefined;this.busy=true;this.draft="";this.barrier();
    try {
      const outcome=await send(crypto.randomUUID(),value);
      if(outcome===false&&form){this.prompt=form;this.draft=value;}
      else if(form)this.previous.delete(form.line);
    }catch(e:any){
      if(form&&value&&!form.fresh)this.previous.set(form.line,value);
      if(this.lastError!==e)this.error(e);
    }finally{
      this.busy=false;this.barrier();
    }
  }
  async command(op:string,path:string,body:any,key:string,method="POST"){
    if(this.uncertain.size&&op!=="cancelJob"&&op!=="abortTurn")throw {message:t.sendingUnknown};
    const line=now()+"  "+this.action;
    try{
      const result=await this.api.command(op,path,body,key,method);
      this.note(line+" · "+(result.changed===false?t.unchanged:t.recorded));
      this.refresh();
      return result;
    }catch(e:any){
      if(e.code==="unclear")this.uncertain.set(key,line);
      else {this.lastError=e;this.note((e.applied==="no"?t.refused+" · ":"")+explain(e));}
      throw e;
    }
  }
  private async input(k:string){
    const p=this.prompt!;
    if(k==="esc"){this.cancel();return;}
    if(k==="enter"){
      if(this.pendingPaint||this.busy)return;
      const invalid=p.validate?.(this.draft);
      if(invalid){this.note(invalid);if(p.fresh)this.draft="";this.barrier();return;}
      if(p.required&&!this.draft.trim())return;
      await this.run(p.send);return;
    }
    if(p.input===undefined)return;
    if(k==="backspace"||k==="delete"){
      const cluster=new Intl.Segmenter().segment(this.draft).containing(this.draft.length-1);
      if(cluster)this.draft=this.draft.slice(0,cluster.index);
    }else if(k==="ctrl+u")this.draft="";
    else if(k==="ctrl+r"&&!p.fresh&&this.previous.has(p.line))this.draft=this.previous.get(p.line)!;
    else if(k==="ctrl+j"&&p.multiline)this.draft+="\n";
    else if(k==="space")this.draft+=" ";
    else if(!["up","down","left","right","pgup","pgdown","tab","home","end"].includes(k)&&!k.startsWith("ctrl+")){
      this.draft+=k.replace(/[\r\n]/g,p.multiline?"\n":" ");
    }
    this.hint="";this.barrier();
  }
  private canRestart(){
    return this.api.state==="read-only"||this.lastError?.code==="not_configured"||this.api.status?.warnings?.some((x:any)=>x.code==="restart_needed");
  }
  async key(k:string,repeat=false,explicitPress=false){
    if(this.closed)return;
    const time=performance.now();
    const repeated=k===this.lastInput&&time-this.lastAt<130;
    this.lastAt=time;this.lastInput=k;
    if(k==="ctrl+c"){this.exit();return;}
    if(this.discardCode){
      if(k==="esc"||k==="enter"){this.discardCode=false;this.barrier();}
      return;
    }
    if(this.prompt&&k!=="ctrl+x"){
      if(k==="enter"&&repeat)return;
      if(this.initiator===k&&(repeat||this.pendingPaint||repeated&&!explicitPress))return;
      this.initiator="";
      await this.input(k);this.draw();return;
    }
    const direction=["up","down","pgup","pgdown","home","end"].includes(k);
    if(k==="q"&&!this.locked&&!this.busy){this.exit();return;}
    if(this.busy&&k!=="ctrl+x")return;
    if(!direction&&k!=="ctrl+x"&&(repeat||this.pendingPaint||(repeated&&!explicitPress&&"suoxrda".includes(k))))return;
    try{
      if(this.locked){await this.screen.key(this,k);return;}
      if(this.overlay){
        if(k==="esc"||k==="?"){this.overlay=undefined;this.reset();return;}
        if(this.overlay==="jobs"){
          const job=[...this.jobList.values()][this.jobIndex];
          if(k==="down")this.jobIndex=Math.min(this.jobIndex+1,Math.max(0,this.jobList.size-1));
          if(k==="up")this.jobIndex=Math.max(0,this.jobIndex-1);
          if(k==="x"&&job&&this.api.can("cancelJob"))await this.command("cancelJob","/v1/jobs/"+encode(job.job)+"/cancel",{},crypto.randomUUID());
        }
      }else if(this.issue){
        if(k==="esc"){this.exit();return;}
        const offer=this.issue.offer;
        if(k==="t"&&offer&&this.seen)this.confirm(offer.effect,this.offerVerb(),async()=>this.api.launch(offer));
        if(k==="R"&&!offer)this.confirm(t.stopped,t.start,async()=>this.api.launch());
      }else if(k==="?"||k==="ctrl+d"||k==="ctrl+g"){
        this.overlay=k==="?"?"keys":k==="ctrl+d"?"error":"jobs";this.reset();return;
      }else if(this.initialized){
        if(/[1-8]/.test(k)&&k.length===1&&this.hasPage(+k)){this.go(+k,k==="8"?{from:this.page===8?1:this.page}:undefined);return;}
        if(k==="ctrl+r"&&this.canRestart()){
          this.confirm(t.restartAsk,t.restart,async()=>this.api.launch(restart));return;
        }
        if(this.uncertain.size&&!direction&&k!=="esc"&&k!=="ctrl+x")return;
        if(k!=="ctrl+d"&&!direction)this.hint="";
        if(await this.screen.key(this,k))return;
      }
      if(direction){
        const dist=Math.max(1,this.height-1);
        const n=k==="home"?0:k==="end"?this.lastScroll:this.scroll+({pgup:-dist,pgdown:dist,up:-1,down:1}[k]??0);
        this.scroll=Math.max(0,Math.min(n,this.lastScroll));this.moved=this.scroll<this.lastScroll;
      }
    }catch(e:any){if(this.lastError!==e)this.error(e);}
    finally{this.draw();}
  }
  private offerVerb(){
    return this.issue.code==="project_not_trusted"?t.allow:this.issue.code==="ledger_not_accepted"?t.history:t.run;
  }
  private launchView():View{
    const w=this.width,e=this.issue,keys:Hint[]=[],rows:Row[]=[];
    const title=t.states[this.api.state]??t.name;
    if(!e){
      const p=this.progress;
      rows.push([], [bold(p?.total!=null?t.check(p.done,p.total):title)]);
      return {title:t.name,rows,keys};
    }
    const details=e.details??{};
    rows.push(...para(explain(e),w,bold),[]);
    if(e.code==="project_not_trusted"&&Array.isArray(details.settings)){
      rows.push(...para(this.priorSettings?t.settingsChanged:t.settings,w,warn),[]);
      for(const item of details.settings){
        const old=this.priorSettings?.find((x:any)=>x.name===item.name);
        const diff=this.priorSettings&&JSON.stringify(old?.value)!==JSON.stringify(item.value);
        const effect=item.name.endsWith("base_url")?t.urlEffect:item.name.endsWith("api_key_env")?t.keyEffect:
          /folder|library|dir/.test(item.name)?t.folderEffect:t.programEffect;
        rows.push(...para([diff?t.changed:"",read(item.name),effect].filter(Boolean).join("   "),w,bold));
        for(const val of [item.value].flat())rows.push(...para(read(val),w));
        if(item.was!=null)rows.push(...para(t.previousSetting+"  "+read(JSON.stringify(item.was)),w,dim));
        rows.push([]);
      }
    }else if(e.code==="ledger_not_accepted"){
      rows.push(...para(t.origins[details.origin]??t.fallback,w),...para(t.until(read(details.last)),w,warn));
    }else for(const [name,value] of Object.entries(details)){
      rows.push(...para(clean(name)+"   "+read(typeof value==="string"?value:JSON.stringify(value)),w));
    }
    if(e.offer){
      rows.push([], ...para(clean(e.offer.effect),w,bold),...para(e.offer.run.map(read).join(" "),w));
      if(this.seen)keys.push(["t",this.offerVerb()]);
      else keys.push([t.scrollHint,t.finishRead]);
    }else keys.push(["R",t.retry]);
    keys.push([t.esc,t.quit]);
    return {title,rows,keys};
  }
  private panel(v:View):View{
    const w=this.width,rows:Row[]=[],keys:Hint[]=[[t.esc,t.back]];
    let title=t.helpTitle;
    if(this.overlay==="keys"){
      rows.push(pane(t.commands,w),...hints(v.keys,w),[],pane(t.guide,w));
      for(const [word,why] of t.labels){
        const lines=wrap(why,w-23);
        for(const [i,line] of lines.entries())rows.push([...pad([bold(i?"":word)],23),line]);
      }
      rows.push([], ...hints([["Ctrl+D",t.details],["Ctrl+G",t.jobs],["q",t.quit]],w));
    }else if(this.overlay==="jobs"){
      title=t.jobs;
      for(const [i,j] of [...this.jobList.values()].entries())rows.push([i===this.jobIndex?accent("› "):"  ",this.jobText(j)]);
      if(!rows.length)rows.push([t.noJobs]);
      else if(this.api.can("cancelJob"))keys.unshift(["↑↓",t.move],["x",t.stop]);
    }else{
      title=t.technical;
      const e=this.lastError??this.issue;
      if(e)rows.push(...para([e.code,e.requestId].filter(Boolean).join("   "),w,bold),
        ...para(clean(e.message??""),w),...para(read(JSON.stringify(e.details??{})),w,dim));
      else rows.push([dim(t.noDetails)]);
    }
    return {title,rows,keys};
  }
  private jobText(j:any){
    const p=j.progress;
    return [t.jobKinds[j.kind]??t.fallback,t.jobState[j.state]??t.fallback,p?.phase,p?.done!=null?p.done+"/"+(p.total??"…"):""].filter(Boolean).join(" ");
  }
  private statusRows(w:number):Row[]{
    const p=this.project,s=this.api.status;
    const rows:Row[]=[];
    if(!p)return rows;
    const state=this.api.state==="offline"?t.offline+" "+this.since:t.states[this.api.state]??t.fallback;
    const a=this.activity;
    const info=[clean(p.name),state,t.sessions[a?.state]??"",a?.steps?a.steps.used+"/"+a.steps.limit+" "+t.steps:"",p.queue?.open==null?"":p.queue.open+" "+t.pending].filter(Boolean);
    const usage:any[]=a?.usage??p.usage??[];
    const tokens=usage.length?usage.reduce((n,x)=>n+x.input+x.output,0).toLocaleString("en-US")+" "+t.tokens:"";
    const cost=usage.length&&usage.every(x=>x.costUsd!=null&&x.unknownCalls===0)?"$"+usage.reduce((sum,x)=>sum+Number(x.costUsd),0).toFixed(4):t.noCost;
    const separator=w<95?" ":" · ";
    const activity=[info.join(separator),[tokens,cost].filter(Boolean).join(separator)];
    const roles=a?.roles??p.roles;
    const names=new Map<string,string[]>();
    for(const [role,label] of [["generator",t.agent],["extractor",t.extractor],["checker",t.checks],["auditor",t.auditor]] as const){
      const name=roles?.[role]?.model??(roles?.[role]?.method==="none"?t.none:t.fallback);
      names.set(name,[...(names.get(name)??[]),label]);
    }
    const models=[...names].map(([m,labels])=>labels.join("/")+"  "+m).join("    ");
    const secondary=[...this.jobList.values()].map(j=>this.jobText(j));
    if(a?.waiting)secondary.push([t.wait[a.waiting.on]??t.wait.upstream,a.waiting.name,a.waiting.until].filter(Boolean).join(" "));
    for(const x of s?.upstreams??[])secondary.push(x.name+" "+(t.services[x.state]??t.fallback)+(x.until?" "+t.time+" "+x.until:""));
    const warnings:string[]=[];
    if(this.document?.auditor===null)warnings.push(t.noAudit);
    if(this.document?.auditor?.relation==="same")warnings.push(t.same);
    if(this.document?.auditor?.relation==="unknown")warnings.push(t.family);
    if(a?.sandbox?.active===false||s?.warnings?.some((x:any)=>x.code==="sandbox_unavailable"))warnings.push(t.sandbox);
    if(p.received)warnings.push(t.received+" "+p.received.until);
    if(p.policy?.refused)warnings.push(t.policyRefused+" · "+p.policy.refused.path+" · "+p.policy.refused.problem);
    if(s?.state==="read_only")warnings.push(t.readOnly[s.reason]??t.states["read-only"]!);
    for(const x of s?.warnings??[])warnings.push(x.code==="durability_os"?t.warning:x.message);
    if(secondary.length)rows.push(...para(secondary.join("    "),w));
    if(warnings.length)rows.push(...para([...new Set(warnings)].join("   ·   "),w,warn));
    rows.push(...para(models,w,dim));
    if(width(activity.join("  "))<=w)rows.push(gap(w,[dim(activity[0]!)],[dim(activity[1]!) ]));
    else for(const group of activity)rows.push(...para(group,w,dim));
    return rows;
  }
  frame(cols:number,lines:number):Row[]{
    const margin=cols>=100?3:1,w=Math.max(24,cols-2*margin);
    if(this.width!==w||this.lastLines!==lines){
      if(this.lastLines)this.screen.event?.(this,"resize",{cols,lines});
      this.width=w;this.lastLines=lines;this.seen=false;this.visible.clear();this.scroll=0;
    }
    const top:Row[]=[],foot:Row[]=[];
    if(this.initialized&&!this.issue){
      const nav:Row=[];
      const pages=w>=104?t.pages:t.compact;
      for(const [i,label] of pages.entries()){
        if(!this.hasPage(i+1))continue;
        if(nav.length)nav.push(w>=104?"   ":" ");
        const item=(i+1)+" "+label;
        nav.push(this.page===i+1?{text:item,bold:true,underline:true,color:"cyan"}:dim(item));
      }
      top.push(nav);
    }
    const status=this.statusRows(w);
    this.height=Math.max(1,lines-top.length-status.length-6);
    const starting=this.issue||!this.initialized;
    let view=starting?this.launchView():this.screen.view(this);
    if(this.overlay)view=this.panel(view);
    const keys=[...view.keys];
    if(this.canRestart()&&!this.issue)keys.push(["Ctrl+R",t.restart]);
    if(this.jobList.size&&!this.overlay)keys.push(["Ctrl+G",t.jobs]);
    const p=this.prompt;
    if(p){
      foot.push(...para(p.line,w,bold));
      keys.length=0;
      if(p.input!==undefined){
        const text=clean(this.draft,"verbatim",true);
        const draft=wrap(text+"▏",w-3);
        const limit=Math.max(2,Math.floor(lines/4));
        if(draft.length>limit)foot.push([dim("…")]);
        for(const line of draft.slice(-limit))foot.push([accent("› "),line]);
        if(!p.fresh&&this.previous.has(p.line))keys.push(["Ctrl+R",t.savedDraft]);
      }
      if(!p.required||this.draft.trim())keys.push([t.enter,p.verb]);
      keys.push([t.esc,t.cancel]);
    }else if(this.busy||this.uncertain.size){
      keys.length=0;
      if(this.busy)foot.push([accent(t.sending)]);
      if(this.canRestart())keys.push(["Ctrl+R",t.restart]);
    }
    for(const item of this.uncertain.values())foot.push(...para(item+" · "+t.sendingUnknown,w,warn));
    if(this.hint&&!this.overlay&&!this.issue){
      foot.push(...para(this.hint,w,this.lastError?warn:dim));
      if(this.lastError&&!this.overlay)keys.push(["Ctrl+D",t.details]);
    }
    if(!p&&!this.overlay&&!this.locked&&!this.busy&&!this.issue&&!this.uncertain.size&&this.initialized){
      const more:Hint=["?",t.help];
      const all=hints([...keys,more],w);
      const keep=1;
      if(all.length>keep){
        const important=keys.filter(([k])=>["Enter","Esc","s","r","g","p","i","n","f","↑↓","←→","Ctrl+R","Ctrl+G",...(this.page===8?["←→","m"]:[])].includes(k));
        if(important.length<keys.length){
          const rest=keys.filter(x=>!important.includes(x));
          keys.splice(0,keys.length,...important);
          for(const k of rest)if(hints([...keys,k,more],w).length<=keep)keys.push(k);
        }
      }
      keys.push(more);
    }
    if(this.discardCode){
      foot.push([warn(t.codeCancelled)]);
      keys.splice(0,keys.length,[t.esc,t.back]);
    }
    const remaining:Row=[];
    const bottom=hints(keys,w);
    if(lines>=29)top.push([]);
    top.push(...(view.sticky??[]));
    if(view.subtitle)top.push(...para(view.subtitle,w,dim));
    const total=view.rows.length;
    const air=lines>=29?1:0;
    let height=Math.max(1,lines-top.length-status.length-foot.length-bottom.length-4-air*2);
    if(!p&&view.readToEnd&&total>height&&height>1){
      foot.push(remaining);
      height--;
    }
    this.height=height;this.lastScroll=Math.max(0,total-height);
    if(view.focus===undefined)this.focus=-1;
    else if(this.focus!==view.focus){
      if(view.focus<this.scroll||view.focus>=this.scroll+height-1)this.scroll=Math.max(0,view.focus-1);
      this.focus=view.focus;
    }
    if(view.bottom&&!this.moved)this.scroll=this.lastScroll;
    this.scroll=Math.min(this.scroll,this.lastScroll);
    const start=this.scroll;
    let end=Math.min(total,start+height);
    // Keep a verdict and its class together. Hidden rows never count towards approval.
    if(height>1&&end<total&&view.rows[end-1]?.some(c=>typeof c!=="string"&&c.keepWithNext)){
      end--;
      this.height--;
    }
    if(view.readToEnd){
      let missing=0;
      for(let i=0;i<total;i++)if((i<start||i>=end)&&!this.visible.has(i))missing++;
      if(missing)remaining.push(accent(view.readToEnd(missing)));
    }
    const counter=total>height?"  "+t.scrollHint+"  "+(start+1)+"–"+end+"/"+total:"";
    const heading=pane(view.title,w-width(counter),true);
    if(counter)heading.push(dim(counter));
    top.splice(top.length-(view.sticky??[]).length-(view.subtitle?1:0),0,heading,...(air?[[]]:[]));
    const rows=[...top,...view.rows.slice(start,end)];
    this.paintedView={start,end,total,epoch:this.epoch,main:!this.overlay&&!p&&!this.busy};
    while(rows.length<lines-status.length-foot.length-bottom.length-3-air)rows.push([]);
    if(status.length)rows.push([dim("─".repeat(w))],...status);
    rows.push([],...foot,...bottom);
    return rows.map(row=>[" ".repeat(margin),...row]);
  }
  painted(){
    const view=this.paintedView;
    if(!view||view.epoch!==this.epoch)return;
    this.pendingPaint=false;
    if(!view.main||this.seen)return;
    for(let i=view.start;i<view.end;i++)this.visible.add(i);
    for(let i=0;i<view.total;i++)if(!this.visible.has(i))return;
    this.seen=true;this.barrier();
  }
}
