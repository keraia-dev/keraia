// SPDX-License-Identifier: AGPL-3.0-only
import { createElement as h } from "react";
import { Box, Text, render, useInput, useWindowSize, type Key } from "ink";
import { App } from "./app.ts";
import { clean } from "./text.ts";
import type { Row } from "./ui.ts";

const names = {
  return:"enter",escape:"esc",upArrow:"up",downArrow:"down",leftArrow:"left",rightArrow:"right",
  pageDown:"pgdown",pageUp:"pgup",home:"home",end:"end",backspace:"backspace",delete:"delete",tab:"tab",
} as const;

function keyName(value:string,key:Key){
  for(const name of Object.keys(names) as (keyof typeof names)[])if(key[name])return names[name];
  return key.ctrl?"ctrl+"+value:value===" "?"space":value;
}

export function terminalRows(rows:Row[]){
  return h(Box,{flexDirection:"column"},...rows.map((row,index)=>
    h(Text,{key:index,wrap:"truncate-end"},...row.map((cell,key)=>{
      const {text,keepWithNext:_,...style}=typeof cell==="string"?{text:cell}:cell;
      return h(Text,{...style,key},clean(text,"trusted"));
    })," ")));
}

function Terminal({app}:{app:App}){
  const {columns,rows}=useWindowSize();
  useInput((value,key)=>{
    if(key.eventType==="release")return;
    const k=keyName(value,key);
    if(k)void app.key(k,key.eventType==="repeat",key.eventType==="press").catch(e=>app.error(e));
  });
  return terminalRows(app.frame(columns,rows));
}

export async function runTui(folder:string):Promise<void>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  let last=0;
  const draw=()=>{
    if(timer)return;
    timer=setTimeout(()=>{
      timer=undefined;last=performance.now();
      instance.rerender(h(Terminal,{app}));
    },Math.max(0,34-(performance.now()-last)));
  };
  const app=new App(folder,draw,()=>instance.unmount());
  const instance=render(h(Terminal,{app}),{
    maxFps:30,alternateScreen:true,incrementalRendering:true,exitOnCtrlC:false,
    kittyKeyboard:{mode:"auto",flags:["disambiguateEscapeCodes","reportEventTypes"]},
    onRender:()=>app.painted(),
  });
  try{
    void app.api.start().catch(e=>app.error(e));
    await instance.waitUntilExit();
  }finally{
    app.close();clearTimeout(timer);
  }
}
if(import.meta.main)await runTui(process.argv[2]??process.cwd());
