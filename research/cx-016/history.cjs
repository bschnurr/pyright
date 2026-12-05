'use strict';
const assert=require('node:assert/strict');
const {Worker,isMainThread,parentPort}=require('node:worker_threads');
const {performance}=require('node:perf_hooks');
const range=n=>Array.from({length:n},(_,i)=>i);
const modes=['directory','signature','cold','history','resident'];
const rng=seed=>n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);};
function compute(x,cost){let v=x|0;for(let i=0;i<cost;i++)v=(Math.imul(v^i,1664525)+1013904223)|0;return v;}
function execute(cache,{roots,costs,versions,limit,reset}){
 if(reset)cache.clear();for(const [d,e] of cache)if(e.version!==versions[d])cache.delete(d);
 let builds=0,work=0;
 const values=roots.map(r=>{let x=r.id;for(const d of r.deps){let e=cache.get(d);if(!e){e={version:versions[d],value:compute(d+Math.imul(versions[d],65537),costs[d])};builds++;work+=costs[d];}cache.delete(d);cache.set(d,e);while(cache.size>limit)cache.delete(cache.keys().next().value);x=(x+e.value)|0;}work+=r.cost;return [r.id,compute(x,r.cost)];});
 return {values,builds,work,resident:[...cache].map(([d,e])=>[d,e.version])};
}
function oracle(s){return s.roots.map(r=>[r.id,compute(r.deps.reduce((x,d)=>(x+compute(d+Math.imul(s.versions[d],65537),s.costs[d]))|0,r.id),r.cost)]);}
function profiles(w){return range(w).map(()=>({resident:[],history:new Map()}));}
function plan(mode,s,ps){const {roots,costs,versions,reset}=s,w=ps.length,queues=range(w).map(()=>[]);
 if(mode==='directory'||mode==='signature'){const ordered=mode==='signature'?roots.map(r=>({r,k:r.hints.join(',')})).sort((a,b)=>a.k<b.k?-1:a.k>b.k?1:a.r.id-b.r.id).map(x=>x.r):roots;ordered.forEach((r,i)=>queues[Math.floor(i*w/roots.length)].push(r));return queues;}
 const known=ps.map(p=>new Set(mode==='resident'&&!reset?p.resident.filter(([d,v])=>v===versions[d]).map(([d])=>d):[])),loads=range(w).map(()=>0);
 const ordered=roots.map(r=>({r,c:r.estimate+r.hints.reduce((a,d)=>a+costs[d],0)})).sort((a,b)=>b.c-a.c||a.r.id-b.r.id);
 for(const {r} of ordered){let best=0,score=Infinity;for(let i=0;i<w;i++){let cost=loads[i]+r.estimate;for(const d of r.hints)if(!known[i].has(d))cost+=costs[d]*(mode==='history'&&!reset?1-.75*(ps[i].history.get(d)??0):1);if(cost<score){score=cost;best=i;}}loads[best]=score;queues[best].push(r);for(const d of r.hints)known[best].add(d);}return queues;
}
function update(ps,qs,results,reset){for(let i=0;i<ps.length;i++){const p=ps[i];p.resident=results[i].resident;if(reset)p.history.clear();for(const [d,v] of p.history){if(v*.5<.0625)p.history.delete(d);else p.history.set(d,v*.5);}for(const r of qs[i])for(const d of r.hints){p.history.delete(d);p.history.set(d,1);}while(p.history.size>64)p.history.delete(p.history.keys().next().value);}}
function make(name,{seed=71,batches=10,n=48,libraries=16,limit=32,depCost=60000,rootCost=4000,layout='shuffled',rotate=false,resetEvery=0,editEvery=0,wrong=false}={}){
 const random=rng(seed),costs=range(libraries).map(i=>depCost*(i%5===0?3:1)),versions=costs.map(()=>0),sessions=[];
 for(let b=0;b<batches;b++){if(editEvery&&b%editEvery===0)versions[random(libraries)]++;const roots=range(n).map(i=>{let lib=Math.floor(i*libraries/n);if(rotate)lib=(lib+b)%libraries;const deps=[lib];if(libraries>1&&i%4===0)deps.push((lib+1)%libraries);const hints=wrong&&i%3===0?[random(libraries)]:[...deps];return {id:i,cost:rootCost,estimate:rootCost,deps,hints};});if(layout==='shuffled')for(let i=roots.length-1;i>0;i--){const j=random(i+1);[roots[i],roots[j]]=[roots[j],roots[i]];}roots.forEach((r,i)=>r.id=i);sessions.push({roots,costs,versions:[...versions],limit,reset:b===0||(resetEvery>0&&b%resetEvery===0)});}
 return {name,sessions};
}
function check(results,s){const values=results.flatMap(r=>r.values).sort((a,b)=>a[0]-b[0]);assert.deepEqual(values,oracle(s));return values.length;}
function test(){let checks=0,plans=0;const rand=rng(463);for(let i=0;i<300;i++){const c=make('random',{seed:i,batches:8,n:rand(40),libraries:1+rand(12),limit:rand(12),depCost:rand(15),rootCost:rand(15),rotate:i%5===0,resetEvery:i%4,editEvery:1+i%4,wrong:i%3===0});for(const w of [1,2,4,8])for(const mode of modes){const ps=profiles(w),caches=range(w).map(()=>new Map());for(const s of c.sessions){const qs=plan(mode,s,ps);const results=qs.map((roots,j)=>execute(caches[j],{...s,roots}));checks+=check(results,s);plans++;update(ps,qs,results,s.reset);assert.ok(caches.every(c=>c.size<=s.limit));assert.ok(ps.every(p=>p.history.size<=64));}}}console.log(JSON.stringify({cases:300,plans,checks,mismatches:0}));}
async function bench(){const cases=[make('stable-shuffled'),make('stable-grouped',{layout:'grouped'}),make('reset-every-edit',{resetEvery:1}),make('sparse-invalidation',{editEvery:1}),make('changing-affinity',{n:8,rotate:true,editEvery:2}),make('small-cache',{limit:3}),make('wrong-hints',{wrong:true}),make('cheap',{depCost:5,rootCost:5}),make('small-batches',{n:8}),make('single-library',{libraries:1})];const workers=range(4).map(()=>new Worker(__filename));
 function call(w,data){return new Promise((resolve,reject)=>{const cleanup=()=>{clearTimeout(timer);w.off('message',msg);w.off('error',err);w.off('exit',exit);};const msg=r=>{cleanup();resolve(r);};const err=e=>{cleanup();reject(e);};const exit=c=>err(Error('exit '+c));const timer=setTimeout(()=>err(Error('timeout')),30000);w.once('message',msg);w.once('error',err);w.once('exit',exit);w.postMessage(data);});}
 async function run(c,mode){const ps=profiles(4);let ms=0,builds=0,work=0,planMs=0,checks=0;for(const s of c.sessions){const start=performance.now(),qs=plan(mode,s,ps),planned=performance.now();const results=await Promise.all(qs.map((roots,i)=>call(workers[i],{...s,roots})));update(ps,qs,results,s.reset);ms+=performance.now()-start;planMs+=planned-start;checks+=check(results,s);builds+=results.reduce((a,r)=>a+r.builds,0);work+=results.reduce((a,r)=>a+r.work,0);}return {ms,planMs,builds,work,checks};}
 const random=rng(29),out=[];try{for(const c of cases){const rec=Object.fromEntries(modes.map(m=>[m,[]]));for(const m of modes)await run(c,m);for(let i=0;i<5;i++){const order=[...modes];for(let j=order.length-1;j>0;j--){const k=random(j+1);[order[j],order[k]]=[order[k],order[j]];}for(const m of order)rec[m].push(await run(c,m));}out.push({case:c.name,records:Object.fromEntries(modes.map(m=>[m,{medianMs:rec[m].map(r=>r.ms).sort((a,b)=>a-b)[2],medianPlanMs:rec[m].map(r=>r.planMs).sort((a,b)=>a-b)[2],builds:rec[m][0].builds,work:rec[m][0].work,samples:rec[m]}]))});}}finally{await Promise.all(workers.map(w=>w.terminate()));}console.log(JSON.stringify({node:process.version,workers:4,warmups:1,trials:5,results:out},null,2));}
if(!isMainThread){const cache=new Map();parentPort.on('message',s=>parentPort.postMessage(execute(cache,s)));}else if(process.argv[2]==='test')test();else bench().catch(e=>{console.error(e);process.exitCode=1;});
