// SPDX-License-Identifier: AGPL-3.0-only
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clean,wrap } from "./text.ts";
import { accent, beside, bold, dim, enc, pad, pane, para, warn, type Hint, type Row, type Screen, type UI, type View } from "./ui.ts";
import { copy as t } from "./copy.ts";
import { claimRows, lookup, pages, jobLine } from "./document.ts";

const exact=(s:string)=>clean(s,"verbatim");
const result=(v:string)=>v==="pass"?t.ok:v==="fail"?t.fail:v==="inconclusive"?t.inconclusive:t.unknown;
const bySource=(s:any)=>[s.host,s.year,s.source].filter(Boolean).join(" · ");
const registry=(r:any)=>clean(r.registry)+"  "+(r.count??t.noReply);
const notice=(s:any)=>[lookup(t.retraction,s?.state,t.unknown),s?.checkedAt?.slice(0,10),...(s?.registries??[])].filter(Boolean).join(" · ");
const valid=(s:string)=>{
  try{const x=new URL(s);return ["https:","http:"].includes(x.protocol)&&!x.username&&!x.password;}
  catch{return false;}
};
function metadata(s:any,w:number){
  const rows:Row[]=[];
  for(const [key,value] of [
    [t.author,(s.authors??[]).join(", ")+(s.moreAuthors?" …":"")],
    [t.access,lookup(t.accessTypes,s.access,t.unknown)], [t.license,s.license??t.fallback],
    [t.version,[s.readVersion??t.fallback,s.readAs].filter(Boolean).join(" · ")],
    [t.identity,result(s.identity?.state)], [t.integrity,notice(s.integrity)],
  ] as const){
    for(const [index,line] of wrap(clean(value),w-20).entries())rows.push([...pad([dim(index?"":key)],20),line]);
  }
  return rows;
}

type Mode="list"|"detail"|"passage"|"searches"|"search"|"cites"|"import"|"web";
export class Sources implements Screen {
  mode:Mode="list";
  list:any[]=[];source:any;search:any;searches:any[]=[];claims:any[]=[];
  job:any;from="folder";online=false;urls:any[]=[];
  index=0;copy=0;passages:any[]=[];at=0;
  enter(u:UI){this.mode="list";this.list=[];this.index=0;if(u.target?.source)void this.detail(u,u.target.source).catch(e=>u.error(e));}
  private show(u:UI,mode:Mode){this.mode=mode;this.index=0;u.reset();}
  private async detail(u:UI,id:string){
    const s=await u.api.get("/v1/sources/"+enc(id));
    this.source=s.mergedInto?await u.api.get("/v1/sources/"+enc(s.mergedInto)):s;
    this.copy=0;this.show(u,"detail");
  }
  async refresh(u:UI){
    const filter=u.doc?"?document="+enc(u.doc):"";
    if(this.mode==="list"&&u.api.has("listSources"))this.list=await pages(u,"/v1/sources"+filter);
    if(this.mode==="detail"&&u.api.has("getSource")){
      const id=this.source.source;
      const newer=await u.api.get("/v1/sources/"+enc(id));
      if(this.source?.source===id)this.source=newer;
    }
    if(this.mode==="import"&&this.job&&u.api.has("getJob")){
      const next=await u.api.get("/v1/jobs/"+enc(this.job.job));
      if(next.job===this.job?.job&&next.revision>=this.job.revision){
        if(this.job.result?.import?.outbound?.consent!==next.result?.import?.outbound?.consent)u.reset();
        this.job=next;
      }
    }
  }
  private async start(u:UI,from:string,key:string,consent?:string){
    const args=consent?{from,consent}:{from};
    const reply=await u.command("importLibrary","/v1/library/import",args,key);
    this.from=from;this.job=reply.job;this.online=!!consent;this.show(u,"import");
    await this.refresh(u);
  }
  private async passage(u:UI,id:string,first:boolean){
    const p=await u.api.get("/v1/fragments/"+enc(id)+"?context=1");
    if(p.source!==this.source.source||p.snapshot!==this.source.snapshots[this.copy]?.snapshot)throw {message:t.changedFile};
    if(first)this.passages=[];
    this.passages.push(p);this.at=this.passages.length-1;this.show(u,"passage");
  }
  private get items(){
    return this.mode==="list"?this.list:this.mode==="searches"?this.searches:this.mode==="cites"?this.claims:this.mode==="search"?this.search.results:[];
  }
  view(u:UI):View{
    const w=u.width,rows:Row[]=[],keys:Hint[]=[];
    const view:View={title:t.sources,rows,keys};
    const s=this.source,snap=s?.snapshots[this.copy];
    if(this.mode!=="list")keys.push([t.esc,t.back]);
    if(this.mode==="detail"){
      const title=[...para(s.title,w-20,bold),...para(bySource(s),w-20,dim)];
      rows.push(...beside([[dim(t.title)]],18,title.map(row=>[dim("│ "),...row])),[],...metadata(s,w),[],pane(t.checkSource,w));
      for(const check of s.checks){
        rows.push(...para([lookup(t.sourceChecks,check.code,t.unknown),result(check.verdict),check.at?.slice(0,10)].filter(Boolean).join("   "),w));
      }
      rows.push([],pane(t.copy,w));
      for(const [i,x] of s.snapshots.entries()){
        if(i===this.copy)view.focus=rows.length;
        rows.push([i===this.copy?accent("› "):"  ",clean(x.fetchedAt+"   "+x.contentType+"   "+x.bytes+" "+t.bytes)]);
        if(x.hidden)rows.push(...para(x.hidden.chars+" "+t.hidden,w,warn));
        if(x.failure)rows.push(...para(t.noText,w,warn));
      }
      if(s.snapshots.length>1)keys.push(["↑↓",t.move]);
      if(snap?.firstFragment&&u.api.has("getFragment"))keys.push([t.enter,t.read]);
      if(snap&&u.api.has("getBlob"))keys.push(["w",t.original]);
      if(u.api.has("listClaims"))keys.push(["c",t.cited]);
      if(s.url&&valid(s.url))keys.push(["v",t.link]);
    }else if(this.mode==="passage"){
      const p=this.passages[this.at];
      view.title=[t.passage,p.section,p.page].filter(Boolean).join(" · ");
      const passage=[...para(s.title,w-16,dim),[],...para(exact(p.text),w-16)];
      rows.push(...beside([[dim(t.title)]],14,passage.map(row=>[dim("│ "),...row])));
      if(this.at)keys.push(["←",t.previous]);
      if(p.after?.length)keys.push(["→",t.next]);
    }else if(this.mode==="import"){
      view.title=t.library;
      const report=this.job?.result?.import;
      if(this.job)rows.push([bold(jobLine(this.job))]);
      if(this.job?.error)rows.push(...para(this.job.error.message,w,warn));
      if(report){
        rows.push([t.imported(report.imported)]);
        for(const item of report.refused)rows.push(...para(exact(item.path)+"   "+lookup(t.refusals,item.reason,t.missing),w,warn));
        const out=report.outbound;
        if(out?.items?.length&&!this.online){
          rows.push([],pane(t.outbound,w));
          for(const item of out.items){
            rows.push([], ...para(clean(item.service)+"   "+exact(item.path),w,bold), ...para(exact(item.value),w));
          }
          if(u.seen&&out.consent&&u.api.can("importLibrary"))keys.push(["s",t.send]);
          else rows.push(...para(t.finishRead,w,dim));
        }
      }
    }else if(this.mode==="web"){
      for(const item of this.urls)rows.push(...para([exact(item.url),item.accepted?t.recorded:t.refused,item.reason?.replaceAll("_"," ")].filter(Boolean).join("   "),w));
    }else{
      const items=this.items;
      this.index=Math.max(0,Math.min(items.length-1,this.index));
      if(this.mode==="list"){
        if(u.api.can("importLibrary"))keys.push(["i",t.import],["z",t.zotero]);
        if(u.api.can("addWebUrls")&&u.doc)keys.push(["w",t.web]);
        if(u.api.has("listSearches"))keys.push(["h",t.searches]);
        if(!items.length)rows.push(...para(t.noSources,w,dim));
      }else if(this.mode==="cites"){
        view.title=t.cited;
        if(!items.length)rows.push([dim(t.noCites)]);
      }else if(this.mode==="searches"){
        view.title=t.searches;
        if(!items.length)rows.push([dim(t.noSearch)]);
      }else{
        view.title=t.search;
        rows.push(...para(this.search.query,w,bold),...para(this.search.registries.map(registry).join("    "),w),[]);
      }
      if(items.length){
        const op=this.mode==="searches"?"getSearch":this.mode==="cites"?"getClaim":"getSource";
        if(u.api.has(op)&&(op!=="getSource"||items[this.index].source))keys.unshift([t.enter,t.open]);
        if(items.length>1)keys.unshift(["↑↓",t.move]);
      }
      for(const [i,x] of items.entries()){
        const selected=i===this.index;
        if(selected)view.focus=rows.length;
        const mark=selected?accent("› "):"  ";
        if(this.mode==="cites")rows.push(...claimRows(x,w,{selected}),[]);
        else if(this.mode==="searches"){
          rows.push(...para(x.query,w-2,selected?bold:dim).map((r,j)=>[j?"  ":mark,...r]),...para(x.registries.map(registry).join("    "),w-2).map(r=>["  ",...r]),[]);
        }else{
          const margin=this.mode==="list"?24:16;
          const title=wrap(clean(x.title),w-margin);
          const status=x.integrity?t.retraction[x.integrity.state]??t.unknown:"";
          const tag=status===t.noNotice?dim(status):warn(status);
          for(const [j,line] of title.entries()){
            const head=[...pad([j?"  ":mark,j?"":tag],margin-2),dim("│ ")];
            rows.push([...head,selected?bold(line):line]);
          }
          const meta=this.mode==="list"?[x.year,x.host,lookup(t.accessTypes,x.access,t.unknown),x.license??t.fallback,x.readVersion,x.citedBy+" "+t.numbers, x.source]:[x.year,x.host,x.source];
          for(const line of wrap(clean(meta.filter(Boolean).join(" · ")),w-margin))rows.push([" ".repeat(margin-2),dim("│ "),dim(line)]);
          if(selected&&this.mode==="list")rows.push(...para(t.identity+"  "+result(x.identity.state)+"    "+notice(x.integrity),w-margin,dim).map(r=>[" ".repeat(margin-2),dim("│ "),...r]));
          rows.push([]);
        }
      }
    }
    return view;
  }
  async key(u:UI,k:string){
    const s=this.source,snap=s?.snapshots[this.copy],item=this.items[this.index];
    if(k==="esc"&&this.mode!=="list"){
      this.show(u,this.mode==="search"?"searches":["passage","cites"].includes(this.mode)?"detail":"list");u.refresh();
    }else if(["up","down"].includes(k)&&(this.items.length||this.mode==="detail")){
      const move=k==="down"?1:-1;
      if(this.mode==="detail")this.copy=Math.max(0,Math.min(s.snapshots.length-1,this.copy+move));
      else this.index=Math.max(0,Math.min(this.items.length-1,this.index+move));
    }else if(k==="enter"&&item?.source&&u.api.has("getSource")&&["list","search"].includes(this.mode))await this.detail(u,item.source);
    else if(k==="enter"&&this.mode==="cites"&&item&&u.api.has("getClaim"))u.go(3,{claim:item.claim,from:4});
    else if(k==="enter"&&this.mode==="searches"&&item&&u.api.has("getSearch")){
      this.search=await u.api.get("/v1/searches/"+enc(item.trace));this.show(u,"search");
    }else if(this.mode==="list"&&k==="h"&&u.api.has("listSearches")){
      this.searches=await pages(u,"/v1/searches"+(u.doc?"?document="+enc(u.doc):""));this.show(u,"searches");
    }else if(this.mode==="list"&&(k==="i"||k==="z")&&u.api.can("importLibrary")){
      u.confirm(t.localImport(k==="i"?t.localFolder:t.zoteroName),k==="i"?t.import:t.zotero,key=>this.start(u,k==="i"?"folder":"zotero",key));
    }else if(this.mode==="import"&&k==="s"&&u.seen&&!this.online&&u.api.can("importLibrary")){
      const out=this.job.result?.import?.outbound;
      if(out?.items.length&&out.consent)u.confirm(t.sendList(out.items.length),t.send,key=>this.start(u,this.from,key,out.consent));
    }else if(this.mode==="list"&&k==="w"&&u.doc&&u.api.can("addWebUrls")){
      const document=u.doc;
      u.confirm(t.addURL(document),t.add,async(key,text)=>{
        const r=await u.command("addWebUrls","/v1/web/urls",{document,urls:text.trim().split(/\s+/)},key);
        this.urls=r.results??[];this.show(u,"web");
      },{input:"",required:true,validate:v=>v.trim().split(/\s+/).every(valid)?undefined:t.invalidURL});
    }else if(this.mode==="detail"&&k==="c"&&u.api.has("listClaims")){
      this.claims=await pages(u,"/v1/claims?source="+enc(s.source));this.show(u,"cites");
    }else if(this.mode==="detail"&&k==="v"&&s.url&&valid(s.url))u.note(exact(s.url));
    else if(this.mode==="detail"&&k==="enter"&&snap?.firstFragment&&u.api.has("getFragment"))await this.passage(u,snap.firstFragment,true);
    else if(this.mode==="detail"&&k==="w"&&snap&&u.api.has("getBlob")){
      u.confirm(t.saveAs+" · "+exact(s.title)+" · "+exact(snap.fetchedAt),t.save,async(_,path)=>{
        const data=await u.api.blob(snap.snapshot);
        await writeFile(resolve(u.api.root,path),data,{flag:"wx",mode:0o600});
        u.note(t.saved+"  "+exact(path));
      },{input:"",required:true});
    }else if(this.mode==="passage"&&k==="left"&&this.at){this.at--;u.reset();}
    else if(this.mode==="passage"&&k==="right"){
      const next=this.passages[this.at].after[0]?.fragment;
      if(this.at+1<this.passages.length){this.at++;u.reset();}
      else if(next)await this.passage(u,next,false);
    }else return false;
    return true;
  }
}
