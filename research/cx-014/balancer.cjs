'use strict';
// Pure scheduling model; no native Pyright state.
const {Worker,isMainThread,parentPort}=require('node:worker_threads');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const modes=['circular','window','global','feedback','memory','signature','seeded'];
function compute(x,c){for(let i=0;i<c;i++)x=(Math.imul(x^i,1664525)+1013904223)|0;return x;}
function rng(seed){return n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);};}
function make(name,{n=128,g=4,k=8,common=0,dep=90000,root=20000,heavy=1,layout='grouped',hint='exact',limit=64,seed=42,skew=false}={}){
 const random=rng(seed),costs=Array.from({length:common+g*k},(_,i)=>dep*(skew&&i%5===0?5:1));
 const roots=Array.from({length:n},(_,id)=>{
  let group=layout==='striped'?id%g:Math.floor(id*g/n);
  if(layout==='tail'&&id<n/4&&id>=n/16)group=id%g;
  const deps=[...Array.from({length:common},(_,i)=>i),...Array.from({length:k},(_,i)=>common+group*k+i)];
  const hints=hint==='missing'?deps.filter(()=>random(3)===0):hint==='wrong'?deps.map(d=>(d+k)%costs.length):hint==='misleading'?Array.from({length:k},(_,i)=>common+Math.floor(id*g/n)*k+i):hint==='random'?Array.from(new Set(deps.map(()=>random(costs.length)))):deps.slice();
  return {id,deps,hints,cost:root*(id<n/4?heavy:1)};
 });return {name,roots,costs,limit};
}
function execute(r,cache,costs,limit){let x=r.id,builds=0,work=r.cost;const built=[];for(const d of r.deps){if(!cache.has(d)){if(cache.size>=limit)cache.delete(cache.keys().next().value);cache.set(d,compute(d,costs[d]));builds++;built.push([d,costs[d]]);work+=costs[d];}const v=cache.get(d);cache.delete(d);cache.set(d,v);x=(x+v)|0;}return {id:r.id,value:compute(x,r.cost),builds,work,built,resident:[...cache.keys()]};}
function planner(c,n,mode){
 const queues=Array.from({length:n},()=>[]),profiles=Array.from({length:n},()=>new Set()),learned=new Map(),age=new Map(),busy=Array(n).fill(null);
 const ordered=mode==='signature'||mode==='seeded'?c.roots.map(r=>({r,key:r.hints.join(',')})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:a.r.id-b.r.id).map(x=>x.r):c.roots;
 ordered.forEach((r,i)=>queues[Math.floor(i*n/c.roots.length)].push(r));let steals=0,scans=0,overrides=0;
 // Same uniform prior for all libraries; only completed build reports refine it.
 const prior=c.costs[0]??0;
 const cost=d=>learned.get(d)??prior;
 const cold=(w,r)=>r.hints.reduce((s,d)=>s+(profiles[w].has(d)?0:cost(d)),0);
 function next(w){
  let donor=-1;for(let i=0;i<n;i++){const q=(w+i)%n;if(queues[q].length){donor=q;break;}}if(donor<0)return;
  const original=donor;let index=0;
  if((mode==='window'||mode==='signature')&&donor!==w&&profiles[w].size){let best=cold(w,queues[donor][0]);for(let i=1;i<n;i++){const q=(w+i)%n;for(let j=0;j<Math.min(8,queues[q].length);j++){const v=cold(w,queues[q][j]);scans++;if(v<best){best=v;donor=q;index=j;}}}}
  if(['global','feedback','memory','seeded'].includes(mode)&&profiles[w].size){
   const candidates=[];for(let i=0;i<n;i++){const q=(w+i)%n;for(let j=0;j<Math.min(8,queues[q].length);j++)candidates.push({q,j,r:queues[q][j]});}
   // Bounded overtaking: when a visible job has been passed 16 times, choose it.
   const forced=candidates.find(x=>(age.get(x.r.id)??0)>=16);let best=Infinity;
   for(const x of forced?[forced]:candidates){const r=x.r;let score=cold(w,r);scans++;
    if(mode!=='global'){
     // Prefer not to take a job that another worker could process cheaply.
     // Busy work estimate is a coarse penalty, not a calibrated finish time.
     let alternative=Infinity;for(let a=0;a<n;a++)if(a!==w)alternative=Math.min(alternative,(busy[a]?.cost??0)+cold(a,r));
     score+=Math.max(0,score-alternative)*.5;
    }
    if(mode==='memory'){const missing=r.hints.filter(d=>!profiles[w].has(d)).length;score+=Math.max(0,profiles[w].size+missing-c.limit)*prior*.5;}
    if(score<best){best=score;donor=x.q;index=x.j;}
   }
   for(const x of candidates)if(x.q!==donor||x.j!==index)age.set(x.r.id,(age.get(x.r.id)??0)+1);
  }
  if(donor!==original||index!==0)overrides++;if(donor!==w)steals++;
  const r=queues[donor].splice(index,1)[0];age.delete(r.id);busy[w]={id:r.id,cost:cold(w,r)};return r;
 }
 function completed(w,r,result){busy[w]=null;const p=profiles[w];if(mode==='feedback'||mode==='memory'||mode==='seeded'){p.clear();for(const d of result.resident)p.add(d);for(const [d,v] of result.built)learned.set(d,v);}
  else if(mode!=='circular'){for(const d of r.hints){p.delete(d);p.add(d);if(p.size>c.limit)p.delete(p.values().next().value);}}}
 return {next,completed,stats:()=>({steals,scans,overrides})};
}
function oracle(c){return c.roots.map(r=>[r.id,compute(r.deps.reduce((x,d)=>(x+compute(d,c.costs[d]))|0,r.id),r.cost)]);}
function simulate(c,n,mode){const p=planner(c,n,mode),cache=Array.from({length:n},()=>new Map()),end=Array(n).fill(0),active=Array(n).fill(null),values=[];let builds=0,work=0;
 function dispatch(w){const r=p.next(w);if(r){const result=execute(r,cache[w],c.costs,c.limit);end[w]+=result.work;active[w]={r,result};}}
 for(let w=0;w<n;w++)dispatch(w);for(;;){let w=-1;for(let i=0;i<n;i++)if(active[i]&&(w<0||end[i]<end[w]))w=i;if(w<0)break;const {r,result}=active[w];active[w]=null;p.completed(w,r,result);values.push([result.id,result.value]);builds+=result.builds;work+=result.work;dispatch(w);}return {values:values.sort((a,b)=>a[0]-b[0]),builds,work,makespan:Math.max(...end),...p.stats()};}
function test(){let checks=0,plans=0;const random=rng(912);for(let i=0;i<300;i++){const c=make('random',{n:random(65),g:1+random(12),k:random(6),common:random(5),dep:random(15),root:random(15),heavy:1+random(6),layout:['grouped','striped','tail'][i%3],hint:['exact','missing','wrong','misleading','random'][Math.floor(i/3)%5],limit:1+random(12),seed:i,skew:!!(i%2)});const expected=oracle(c);for(const n of [1,2,4,8])for(const mode of modes){const r=simulate(c,n,mode);assert.deepEqual(r.values,expected);checks+=r.values.length;plans++;}}console.log(JSON.stringify({cases:300,plans,checks,mismatches:0}));}
if(!isMainThread){let cache,costs,limit;parentPort.on('message',m=>{if(m.reset){cache=new Map();costs=m.costs;limit=m.limit;parentPort.postMessage({ready:true});}else parentPort.postMessage(execute(m.root,cache,costs,limit));});}
else if(process.argv[2]==='test')test();
else (async()=>{const n=4,workers=Array.from({length:n},()=>new Worker(__filename));
 const allCases=[make('balanced'),make('skewed-grouped',{heavy:12}),make('striped',{heavy:12,layout:'striped'}),make('mixed-tail',{heavy:12,layout:'tail'}),make('common-tail',{heavy:12,layout:'tail',common:16}),make('cheap-tail',{heavy:12,layout:'tail',dep:10,root:10}),make('missing-hints',{heavy:12,layout:'tail',hint:'missing'}),make('wrong-hints',{heavy:12,layout:'tail',hint:'wrong'}),make('misleading-hints',{heavy:12,layout:'tail',hint:'misleading'}),make('random-hints',{heavy:12,layout:'tail',hint:'random'}),make('eviction',{heavy:12,layout:'tail',limit:4}),make('unique',{g:128,k:2,heavy:12,dep:40000}),make('cost-skew',{heavy:8,layout:'striped',skew:true}),make('root-heavy',{heavy:15,layout:'striped',dep:1000,root:100000})];
 const cases=process.argv[2]==='holdout'?allCases.filter(c=>['misleading-hints','random-hints','mixed-tail'].includes(c.name)):process.argv[2]==='repeat'?allCases.filter(c=>['balanced','striped','mixed-tail','cost-skew','root-heavy','cheap-tail'].includes(c.name)):allCases;
 function run(c,mode){return new Promise((resolve,reject)=>{const start=performance.now(),p=planner(c,n,mode),values=[],listeners=[];let builds=0,work=0,done=0,closed=false;const timer=setTimeout(()=>finish(Error('timeout')),30000);
  function finish(err){if(closed)return;closed=true;clearTimeout(timer);for(const [w,msg,fail,exit] of listeners){w.off('message',msg);w.off('error',fail);w.off('exit',exit);}if(err)reject(err);else resolve({ms:performance.now()-start,values:values.sort((a,b)=>a[0]-b[0]),builds,work,...p.stats()});}
  for(let w=0;w<n;w++){const worker=workers[w];let active;function dispatch(){active=p.next(w);if(active)worker.postMessage({root:active});else if(++done===n)finish();}function msg(r){try{if(!r.ready){assert.equal(r.id,active.id);p.completed(w,active,r);values.push([r.id,r.value]);builds+=r.builds;work+=r.work;}dispatch();}catch(e){finish(e);}}const fail=e=>finish(e),exit=code=>finish(Error('worker exit '+code));listeners.push([worker,msg,fail,exit]);worker.on('message',msg);worker.on('error',fail);worker.on('exit',exit);worker.postMessage({reset:true,costs:c.costs,limit:c.limit});}
 });}
 const random=rng(83),results=[];try{for(const c of cases){const expected=oracle(c),records=Object.fromEntries(modes.map(m=>[m,{samples:[],builds:[],steals:[],overrides:[],scans:[]}])) ;for(const m of modes)for(let i=0;i<2;i++)assert.deepEqual((await run(c,m)).values,expected);for(let t=0;t<5;t++){const order=modes.slice();for(let i=order.length-1;i>0;i--){const j=random(i+1);[order[i],order[j]]=[order[j],order[i]];}for(const m of order){const r=await run(c,m);assert.deepEqual(r.values,expected);const rec=records[m];rec.samples.push(r.ms);for(const k of ['builds','steals','overrides','scans'])rec[k].push(r[k]);}}const median=a=>a.slice().sort((a,b)=>a-b)[2];for(const r of Object.values(records)){r.medianMs=median(r.samples);r.medianBuilds=median(r.builds);r.medianSteals=median(r.steals);r.medianOverrides=median(r.overrides);}results.push({name:c.name,simulation:Object.fromEntries(modes.map(m=>{const {values,...s}=simulate(c,n,m);return [m,s];})),records});}console.log(JSON.stringify({node:process.version,workers:n,warmups:2,trials:5,results},null,2));}finally{await Promise.all(workers.map(w=>w.terminate()));}
})().catch(e=>{console.error(e);process.exitCode=1;});
