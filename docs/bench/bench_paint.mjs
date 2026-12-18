import { spawn } from 'node:child_process';
import fs from 'node:fs';
const EDGE='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function connect(url){return new Promise((res,rej)=>{const ws=new WebSocket(url);let id=0;const p=new Map();ws.addEventListener('open',()=>res({send:(m,params={})=>new Promise((a,b)=>{const i=++id;p.set(i,{a,b});ws.send(JSON.stringify({id:i,method:m,params}));}),close:()=>ws.close()}));ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&p.has(m.id)){const q=p.get(m.id);p.delete(m.id);m.error?q.b(new Error(JSON.stringify(m.error))):q.a(m.result);}});ws.addEventListener('error',()=>rej(new Error('ws')));});}
const [, , ver, dir, port, gpu] = process.argv;
const MOCK=`(()=>{const L={};const b=[{id:'msedge',name:'Microsoft Edge',path:'C:\\\\Edge\\\\msedge.exe'}];window.__TAURI__={core:{invoke:async(c,a)=>{if(c==='bootstrap')return JSON.parse(JSON.stringify({app:{version:'3.1.0',author:'a',license:'MIT',repo_url:'u'},settings:{theme:'dark',browser_id:'',browser_name:'',browser_path:'',onboarding_seen:true,sound:false,auto_open:false},browsers:b,last_result:null,online:false,proxy_warn:false,data_dir:'C:\\\\d',boot_note:''}));if(c==='update_settings')return a.settings;if(c==='get_history')return {entries:[],last_result:null};if(c==='list_browsers')return b;return null;}},event:{listen:async(n,cb)=>{L[n]=cb;return()=>{};}},window:{getCurrentWindow:()=>({minimize:async()=>{},toggleMaximize:async()=>{},setTheme:async()=>{},close:async()=>{},startDragging:async()=>{}})}};window.__mock={emit:(n,p)=>L[n]&&L[n]({payload:p})};})();`;
(async()=>{
 const prof=`${process.env.TEMP}\\edge-bp-${ver}-${Date.now()}`;
 const args=['--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions',`--remote-debugging-port=${port}`,`--user-data-dir=${prof}`,'--window-size=1080,720','about:blank'];
 if(gpu==='0') args.push('--disable-gpu');
 const ch=spawn(EDGE,args,{stdio:'ignore'});
 try{
  let t;for(let i=0;i<150&&!t;i++){try{const l=await (await fetch(`http://127.0.0.1:${port}/json`)).json();t=l.find(x=>x.type==='page');}catch{} if(!t)await sleep(50);}
  const c=await connect(t.webSocketDebuggerUrl);const send=(m,p={})=>c.send(m,p);
  await send('Page.enable');await send('Runtime.enable');await send('Page.addScriptToEvaluateOnNewDocument',{source:MOCK});
  await send('Page.navigate',{url:'file:///'+dir.replace(/\\/g,'/')+'/index.html'});
  for(let i=0;i<200;i++){try{const r=await send('Runtime.evaluate',{expression:"!!document.querySelector('#btn-start')",returnByValue:true});if(r.result.value)break;}catch{} await sleep(30);}
  await sleep(600);
  const raf=await send('Runtime.evaluate',{expression:`new Promise(res=>{let n=0,t0=performance.now(),last=t0,maxGap=0;function f(t){const g=t-last;last=t;if(g>maxGap)maxGap=g;n++;if(t-t0<1200)requestAnimationFrame(f);else res({fps:+(n/((t-t0)/1000)).toFixed(1),maxGap:+maxGap.toFixed(1)});}requestAnimationFrame(f);})`,awaitPromise:true,returnByValue:true});
  const shots=[];for(let i=0;i<12;i++){const t0=performance.now();await send('Page.captureScreenshot',{format:'jpeg',quality:80,fromSurface:true});shots.push(performance.now()-t0);await sleep(40);}
  shots.sort((a,b)=>a-b);
  const metrics=(await send('Performance.getMetrics')).metrics;const md=Object.fromEntries(metrics.map(m=>[m.name,m.value]));
  console.log(JSON.stringify({ver,gpu,raf:raf.result.value,shot_median:+shots[6].toFixed(1),shot_min:+shots[0].toFixed(1),TaskDuration:+(md.TaskDuration||0).toFixed(3),JSHeap:md.JSHeapUsedSize}));
  c.close();
 }finally{try{ch.kill()}catch{} await sleep(300);try{fs.rmSync(prof,{recursive:true,force:true})}catch{}}
})();
