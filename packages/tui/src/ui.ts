// SPDX-License-Identifier: AGPL-3.0-only
import type { Connection } from "./connection.ts";
import { clean, cut, width, wrap } from "./text.ts";

export type Cell = { text: string; keepWithNext?: boolean; color?: string; bold?: boolean; dimColor?: boolean; underline?: boolean; inverse?: boolean };
export type Row = (string | Cell)[];
export type Hint = [string, string];
export type View = { title: string; rows: Row[]; keys: Hint[]; focus?: number; subtitle?: string; bottom?: boolean; readToEnd?:(remaining:number)=>string; sticky?: Row[] };
export type Screen = {
  refresh(u:UI):Promise<void>;
  view(u:UI):View;
  key(u:UI,k:string):boolean|Promise<boolean>;
  enter?(u:UI):void;
  event?(u:UI,event:string,data:any):void;
};
export type Input = {fresh?:boolean;input?:string; required?:boolean; multiline?:boolean; validate?:(s:string)=>string|undefined};
export interface UI {
  page:number; target:any; doc:string; session:string; project:any; api:Connection; width:number; height:number; scroll:number; seen:boolean; locked:boolean;
  draft:string; prompting:boolean;
  submit(send:(key:string)=>Promise<void>):void; reset():void; draw():void; refresh():void; go(page:number,target?:any):void;
  note(text:string):void; error(e:any):void; cancel(reason?:string):void;
  confirm(line:string,verb:string,send:(key:string,text:string)=>Promise<void>,opts?:Input):void;
  ask(label:string,verb:string,initial:string,apply:(value:string)=>void|Promise<void>):void;
  command(op:string,path:string,body:any,key:string,method?:string):Promise<any>;
}
export const bold=(text:string):Cell=>({text,bold:true});
export const dim=(text:string):Cell=>({text,dimColor:true});
export const accent=(text:string):Cell=>({text,color:"cyan",bold:true});
export const warn=(text:string):Cell=>({text,color:"yellow"});
export const bad=(text:string):Cell=>({text,color:"red",bold:true});
export const txt=(text:string):Cell=>({text});
export const para=(s:string,w:number,style:(t:string)=>Cell=txt):Row[]=>wrap(clean(s,"display",true),w).map(t=>[style(t)]);
export const size=(row:Row)=>row.reduce((n,c)=>n+width(typeof c==="string"?c:c.text),0);
export const pad=(row:Row,n:number):Row=>[...row," ".repeat(Math.max(0,n-size(row)))];
export const short=(s:string,n:number)=>width(s)<=n?s:cut(s,n-1)+"…";
export const beside=(left:Row[],n:number,right:Row[]):Row[]=>Array.from({length:Math.max(left.length,right.length)},(_,i)=>[...pad(left[i]??[],n),...right[i]??[]]);
export const enc=encodeURIComponent;

/** Adjacent panes share a three-column gutter, even on wrapped lines. */
export function tiles(left:Row[],columns:number,right:Row[]):Row[] {
  return Array.from({length:Math.max(left.length,right.length)},(_,i)=>[
    ...pad(left[i]??[],columns),dim(" │ "),...(right[i]??[]),
  ]);
}

export function pane(title:string,n:number,active=false):Row {
  const label = short(clean(title), n-1);
  return [(active ? accent : bold)(label), " ", dim("─".repeat(Math.max(0,n-1-width(label))))];
}
