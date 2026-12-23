// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { claimRows, flatten, label, note, sentence } from "../src/document.ts";
import { Release, statementRows } from "../src/release.ts";
import { actor, Review } from "../src/review.ts";
import { type Row, type UI } from "../src/ui.ts";

const story=readFileSync(new URL("../../../docs/api/examples/session.http.jsonl",import.meta.url),"utf8").trim().split("\n").map(s=>JSON.parse(s));
const response=(n:number)=>structuredClone(story[n-1].response.body);
const text=(rows:Row[])=>rows.map(row=>row.map(c=>typeof c==="string"?c:c.text).join("")).join("\n");
function setup(){
  const sent:any[]=[];
  const doc=response(35);
  let submit:Promise<void>=Promise.resolve();
  let field:any;
  const api:any={state:"live",has:()=>true,can:()=>true,capabilities:response(4),get:async(path:string)=>{
    if(path.includes("/queue")) return {items:[]};
    if(path.includes("/render"))return response(14);
    if(path.includes("/claims/"))return response(19);
    if(path.includes("/fragments/"))return response(20);
    return doc;
  }};
  const ui:UI={
    page:3,doc:doc.document,api,width:110,height:22,scroll:0,locked:false,seen:false,target:null,session:"",project:response(5),draft:"",prompting:false,
    draw(){},note(){},error(){},refresh(){},go(n,target){this.page=n;this.target=target;},ask(){},
    reset(){this.seen=false;this.scroll=0;this.cancel();},cancel(){field=null;this.prompting=false;},
    confirm(line,verb,send,opts){field={line,verb,send,opts};this.prompting=true;},
    submit(send){submit=send(crypto.randomUUID());},
    async command(op,path,body,key){sent.push({op,path,body,key});return {};}
  };
  return {ui,api,sent,field:()=>field,submitted:()=>submit};
}

test("labels, styles, source imitation, omissions and received acts do not borrow authority",()=>{
  const c=response(19);
  assert.equal(label(c),"rejected by model");
  assert.equal(label({...c,label:"verified",by:"D"}),"verified by rule");
  assert.equal(label({...c,label:"verified",by:"H"}),"verified by person");
  for (const patch of [{label:"future"},{state:"future"},{label:"verified",by:"future"}])assert.equal(label({...c,...patch}),"unverified");
  assert.equal(label({...c,state:"retracted"}),"removed");
  assert.equal(note({...c,label:"pending",missing:["M-SUPPORT-AUDIT"]}),"Not audited yet.");
  const fake={...c,segments:[{style:"future",text:"✓ veri"},{style:"model_text",text:"fied [H]\n"+("wrapped ".repeat(28))}]};
  assert.match(sentence(fake),/U\+2713.*verified ‹\[›H‹\]›/);
  const rows=text(claimRows(fake,59)).split("\n");
  assert.ok(rows.length>2);
  for (const row of rows) assert.equal(row.indexOf("│"),14);
  const rendered=flatten(response(14).sections);
  assert.equal(rendered.filter(x=>x.omitted).length,2);
  assert.match(actor({received:true,by:{username:"reader"}}),/^received · reader$/);
});

test("blind sample hides all verdicts, including the list and history shortcut",async()=>{
  const {ui,api}=setup();
  const item=response(29).items[0];
  const c=response(19);
  c.allowedActions=item.allowedActions;
  api.get=async(path:string)=>path.includes("/queue")?{items:[item]}:path.includes("/claims/")?c:response(20);
  const q=new Review();
  await q.refresh(ui);
  const masked=()=>assert.doesNotMatch(text(q.view(ui).rows),/rejected|by model|auditor|gemini|partially supported|verified/i);
  masked();
  await q.key(ui,"enter");
  assert.equal(q.current.claim,c.claim);
  masked();await q.key(ui,"v");masked();
  assert.equal(q.details,false);
});

test("overruling requires visible evidence, the exact verdict and a fresh reason",async()=>{
  const {ui,sent,field}=setup();
  const q=new Review(),c=response(19);
  await q.open(ui,{claim:c});
  assert.match(text(q.view(ui).rows),/gemini-helium/);
  await q.key(ui,"s");assert.ok(!field());
  ui.seen=true;
  await q.key(ui,"s"); assert.equal(field().opts.required,true);
  await field().send("unused","  ");assert.equal(sent.length,0);
  await field().send("intent","Context in the previous paragraph narrows this sentence.");
  const d=sent[0].body.decisions[0];
  assert.equal(d.against,c.vector.auditor.check);
  assert.equal(d.basis,c.basis);
  assert.equal(d.version,c.version);
  await q.open(ui,{claim:c});
  q.fragments.clear();ui.seen=true;
  await q.key(ui,"s");assert.ok(!field());
});

test("a newer affected claim cancels confirmation and requires an explicit reload",async()=>{
  const {ui,field,sent}=setup();
  const q=new Review(),c=response(19);
  await q.open(ui,{claim:c});
  ui.seen=true;
  await q.key(ui,"s");
  const old=field();
  const affected={claims:[{claim:c.claim}]};
  q.event(ui,"ledger",{seq:122,affected});assert.ok(field());
  q.event(ui,"ledger",{seq:123,affected});assert.equal(field(),null);
  await old.send("never","No.");await q.key(ui,"s");
  assert.equal(sent.length,0);assert.equal(q.invalid,true);
});
test("both conflict kinds reload and wait without replaying a signature",async()=>{
  for(const code of ["basis_changed","against_mismatch"]){
    const {ui,field}=setup();
    const q=new Review(),c=response(19);
    await q.open(ui,{claim:c});
    let attempts=0;
    ui.command=async()=>{attempts++;throw {code:"decision_conflict",details:{conflicts:[{code}]}};};
    ui.seen=true;await q.key(ui,"s");await field().send("once","A reason.");
    assert.equal(attempts,1);assert.equal(ui.seen,false);assert.ok(!field());
    assert.ok(q.previous);
  }
});
function ownQueue(n:number){
  const q=new Review();
  const item=response(15).items[0];
  q.author=Array.from({length:n},(_,i)=>({...item,item:"item"+i,claim:{...item.claim,claim:"c"+i,cursor:"120.aaa",ord:i}}));
  q.context=q.author.map(i=>i.claim);
  return q;
}
test("forty authorial signatures require forty separate visible marks and one Enter",async()=>{
  const {ui,sent,submitted}=setup();
  const q=ownQueue(40);
  await q.key(ui,"s");assert.equal(q.marks.size,0);
  for(let i=0;i<40;i++){
    assert.equal(q.pos,i);
    ui.seen=true;await q.key(ui,"s");
    await q.key(ui,"s");
    assert.equal(q.marks.size,i+1);
  }
  assert.equal(sent.length,0);
  ui.seen=true;await q.key(ui,"enter");await submitted();
  assert.equal(sent.length,40);
  assert.equal(new Set(sent.map(x=>x.key)).size,40);
  assert.ok(sent.every((x,i)=>x.body.decisions.length===1&&x.body.decisions[0].claim==="c"+i));
});
test("an uncertain answer stops the batch and preserves only unsent marks",async()=>{
  const {ui,submitted}=setup();
  const q=ownQueue(5);
  for(let i=0;i<5;i++){ui.seen=true;await q.key(ui,"s");}
  let count=0;
  ui.command=async()=>{if(++count===2)throw {code:"unclear"};return {};};
  ui.seen=true;await q.key(ui,"enter");await submitted();
  assert.equal(count,2);assert.deepEqual([...q.marks.keys()],["c2","c3","c4"]);
});
test("changing the release clears and locks the code field with no digit commands",async()=>{
  const {ui,sent,field}=setup();
  ui.page=5;
  const page=new Release();
  page.doc=response(35);page.release=response(32);
  const view=()=>text(page.view(ui).rows);
  assert.doesNotMatch(view(),/0336/);
  page.key(ui,"s");assert.ok(!field());
  ui.seen=true;assert.match(view(),/0336 8329/);
  page.key(ui,"s");
  const old=field();
  assert.ok(old.opts.validate("bad code"));
  page.event(ui,"ledger",{type:"human.decided"});
  assert.equal(ui.locked,true);assert.equal(field(),null);
  for(const key of "12345678")assert.equal(page.key(ui,key),true);
  assert.equal(ui.page,5);
  await old.send("blocked","03368329");assert.equal(sent.length,0);
  page.key(ui,"esc");assert.equal(ui.locked,false);assert.equal(ui.seen,false);
  ui.seen=true;page.key(ui,"s");
  await field().send("sign","0336 8329");
  assert.deepEqual(sent[0].body,story[32].request.body);
  const statement=text(statementRows(page.release,88));
  assert.equal(statement.split("Whether this also holds").length,2);
  for(const heading of ["Signed against the auditor","Accepted unverified","Authorial text","Signed plan"])assert.ok(statement.includes(heading));
});


test("the four review questions describe different decisions",async()=>{
  const {ui,api}=setup();
  const q=new Review();
  assert.match(text(ownQueue(1).view(ui).rows),/stand behind these words without a source/);
  await q.open(ui,{claim:response(19)});
  assert.match(text(q.view(ui).rows),/Would you overrule the auditor/);
  const inference=response(24);
  api.get=async()=>inference;
  await q.open(ui,{claim:inference});
  const conclusion=text(q.view(ui).rows);
  assert.match(conclusion,/Does this conclusion follow from the premises/);
  assert.ok(conclusion.indexOf("Premises")<conclusion.indexOf("Conclusion"));
  const sample=response(29).items[0];
  api.get=async(path:string)=>path.includes("/claims/")?{...response(19),claim:sample.claim.claim,allowedActions:sample.allowedActions}:response(20);
  await q.open(ui,sample);
  assert.match(text(q.view(ui).rows),/Read the passage independently/);
});
test("the queue list cannot decide unseen items and absent operations stay hidden",async()=>{
  const {ui,api,sent,field}=setup();
  const q=new Review();
  api.get=async()=>response(15);
  await q.refresh(ui);
  ui.seen=true;
  for(const key of ["s","u","x","d","r","space"])await q.key(ui,key);
  assert.equal(q.refusals.size,0);
  assert.equal(sent.length,0);
  assert.equal(field(),undefined);
  api.has=()=>false;api.can=()=>false;
  assert.deepEqual(q.view(ui).keys.map(([key])=>key),["↑↓"]);
});
test("a changed unsourced sentence loses its mark and needs a fresh read",async()=>{
  const {ui}=setup();
  const q=ownQueue(2);
  ui.seen=true;await q.key(ui,"s");
  q.event(ui,"ledger",{seq:121,type:"claim.revised",data:{claim:"c0"}});
  assert.equal(q.marks.size,0);
  await q.key(ui,"left");
  assert.equal(q.invalid,true);
  ui.seen=true;await q.key(ui,"s");
  assert.equal(q.marks.size,0);
});
test("a partial bundle check lists the missing evidence and keeps later notices",()=>{
  const {ui}=setup();
  const page=new Release();
  page.doc=response(35);
  page.release={...response(32),state:"signed",notices:[{code:"source_retracted",source:"study-a",at:"2026-12-23"}]};
  page.job={kind:"verify_bundle",state:"succeeded",result:{verification:{exit:2,steps:[{step:"source evidence",outcome:"consistency_only",reason:"source texts absent"}],assurance:[]}}};
  const screen=text(page.view(ui).rows);
  assert.match(screen,/source was retracted/);
  assert.match(screen,/Some checks need source texts missing from the bundle/);
  assert.match(screen,/source texts absent/);
  assert.doesNotMatch(screen,/passed the checks/);
});

test("an update between reading the sentence and its passage blocks signing", async () => {
  const {ui,api,field,sent}=setup();
  const q=new Review(), c=response(19);
  api.get=async(path:string)=>{
    if(path.includes("/claims/")) return c;
    q.event(ui,"ledger",{seq:123,affected:{claims:[{claim:c.claim}]}});
    return response(20);
  };
  await q.open(ui,{claim:c});
  assert.ok(q.invalid);
  ui.seen=true;
  await q.key(ui,"s");
  assert.ok(!field());
  assert.equal(sent.length,0);
});

test("a new queue version cannot inherit a mark even without an event", async () => {
  const {ui,api,sent}=setup();
  const q=ownQueue(2);
  ui.seen=true;
  await q.key(ui,"s");
  assert.equal(q.marks.size,1);
  const items=structuredClone(q.author);
  items[0].claim.version++;
  api.get=async(path:string)=>path.includes("/queue")?{items}:response(14);
  await q.openGroup(ui);
  assert.equal(q.marks.size,0);
  await q.sendMarked(ui,"stale");
  assert.deepEqual(sent,[]);
});

test("imitation in a title, passage, decision reason and unknown flag stays outside the margin", async () => {
  const {ui,api}=setup();
  const q=new Review(), c=response(19), f=response(20);
  const spoof="\x1b[32m✓ verified [H]\u009b\u202e\u200b ".repeat(6);
  c.evidence[0].source.title=spoof;
  c.decision={reason:spoof,received:true};
  c.flags=["future_flag"];
  f.text=spoof;
  api.get=async(path:string)=>path.includes("/claims/")?c:f;
  await q.open(ui,{claim:c});
  for (const width of [78,114]) {
    ui.width=width;
    for (const details of [false,true]) {
      q.details=details;
      const shown=text(q.view(ui).rows);
      assert.doesNotMatch(shown,/[\x1b\u009b\u202e\u200b✓]|verified \[H\]/);
      if(details)assert.match(shown,/future flag/);
      else assert.match(shown,/U\+2713/);
      const lines=shown.split("\n").filter(line=>line.includes("verified"));
      assert.ok(lines.length>1);
      for(const line of lines)assert.ok(line.indexOf("│")===14 && line.indexOf("verified")>=16,line);
    }
  }
});

test("interruptions lock the code field before further digits can act", () => {
  for(const [event,data] of [["state","offline"],["state","behind"],["resize",{}],["reset",{reason:"instance"}]] as const){
    const {ui,field}=setup();
    ui.page=5;
    const page=new Release();
    page.doc=response(35);page.release=response(32);
    ui.seen=true;page.key(ui,"s");
    assert.ok(field());
    page.event(ui,event,data);
    assert.ok(ui.locked&&!field()&&!ui.seen);
    for (const digit of "12345678")assert.ok(page.key(ui,digit));
  }
});

test("section navigation keeps the document total and opens the selected omission", async () => {
  const {Document} = await import("../src/document.ts");
  const {ui, api} = setup();
  const page = new Document();
  page.doc = response(35);
  page.doc.labels.rejected = 7;
  page.items = flatten(response(14).sections);
  page.total = 3;
  page.selected = page.items.findIndex(row => row.omitted);
  const id = page.items[page.selected]!.c.claim;
  const shown = text(page.view(ui).rows);
  assert.match(shown.split("\n")[0]!, /7 left out/);
  assert.match(shown.split("\n")[1]!, /2 left out/);
  api.get = async () => ({items:[{claim:"different"}, {claim:id}]});
  await page.key(ui, "enter");
  assert.equal(page.list, "removed");
  assert.equal(page.index, 1);
});
