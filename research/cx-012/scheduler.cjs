'use strict';
// Pure synthetic scheduling model. No native Pyright data or cache sharing.
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
function compute(seed, cost) {
    let v = seed | 0;
    for (let i = 0; i < cost; i++) v = (Math.imul(v ^ i, 1664525) + 1013904223) | 0;
    return v;
}
function evaluate(roots, costs) {
    const cache = new Map(); let work = 0;
    const values = roots.map(r => {
        let sum = r.id;
        for (const d of r.deps) {
            if (!cache.has(d)) { cache.set(d, compute(d, costs[d])); work += costs[d]; }
            sum = (sum + cache.get(d)) | 0;
        }
        work += r.cost;
        return [r.id, compute(sum, r.cost)];
    });
    return {values, builds: cache.size, work};
}
// Directory: equal contiguous queues (static approximation, not native stealing).
// LPT: longest estimated standalone root first, least-loaded worker.
// Overlap: minimize predicted completion time with only cold dependency costs.
// Guarded: keep directory schedule unless projected makespan falls >= 10%.
function plan(roots, estimates, n, mode) {
    if (!Number.isInteger(n) || n < 1 || n > 32) throw Error('invalid worker count');
    const queues = Array.from({length:n}, () => []);
    const deps = Array.from({length:n}, () => new Set());
    const loads = Array(n).fill(0);
    const add = (w,r) => {
        queues[w].push(r); loads[w] += r.estimate;
        for (const d of r.hints) if (!deps[w].has(d)) { deps[w].add(d); loads[w] += estimates[d]; }
    };
    if (mode === 'directory' || mode === 'signature') {
        const ordered = mode === 'signature' ? roots.map(r=>({r,key:r.hints.slice().sort((a,b)=>a-b).join(',')})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:a.r.id-b.r.id).map(x=>x.r) : roots;
        ordered.forEach((r,i) => add(Math.floor(i*n/roots.length),r));
    } else {
        if (mode === 'guarded' && (roots.length < 2*n || roots.length*n > 65536 || roots.reduce((sum,r)=>sum+r.hints.length,0)*n>1000000)) return plan(roots,estimates,n,'directory');
        const sorted = roots.map(r => ({r, standalone:r.estimate+r.hints.reduce((sum,d)=>sum+estimates[d],0)})).sort((a,b)=>b.standalone-a.standalone || a.r.id-b.r.id);
        for (const {r} of sorted) {
            let best=0, score=Infinity;
            for (let w=0; w<n; w++) {
                const predicted=loads[w]+r.estimate+(mode==='lpt'?0:r.hints.reduce((s,d)=>s+(deps[w].has(d)?0:estimates[d]),0));
                if (predicted < score) {score=predicted;best=w;}
            }
            add(best,r);
        }
        if (mode==='guarded') {
            const baseline=plan(roots,estimates,n,'directory');
            if (Math.max(...loads) >= .9*baseline.predicted) return baseline;
        }
    }
    return {queues,predicted:Math.max(...loads),predictedWork:loads.reduce((a,b)=>a+b,0)};
}
function rng(seed) {return n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);};}
function makeCase(name,{n=128,groups=8,common=0,local=8,depCost=90000,rootCost=1500,layout='grouped',skew=false,hintMode='exact',seed=42}={}) {
    const random=rng(seed),costs=Array.from({length:common+groups*local},(_,i)=>depCost*(skew&&i%7===0?5:1));
    const roots=Array.from({length:n},(_,i)=>{
        const g=layout==='striped'?i%groups:Math.floor(i*groups/n);
        const deps=[...Array.from({length:common},(_,j)=>j),...Array.from({length:local},(_,j)=>common+g*local+j)];
        const cost=rootCost*(skew&&i%13===0?25:1);
        const hints=hintMode==='missing'?deps.filter(()=>random(3)===0):hintMode==='wrong'?deps.map(d=>(d+local)%costs.length):hintMode==='misleading'?Array.from({length:local},(_,j)=>common+Math.floor(i*groups/n)*local+j):deps.slice();
        return {id:i,cost,estimate:hintMode==='wrong'?rootCost:cost,deps,hints:[...new Set(hints)]};
    });
    const estimates=costs.map(c=>hintMode==='wrong'?depCost:c);
    return {name,roots,costs,estimates};
}
const modes=['directory','lpt','signature','overlap','guarded'];
function oracle(c) {return c.roots.map(r=>[r.id,compute(r.deps.reduce((v,d)=>(v+compute(d,c.costs[d]))|0,r.id),r.cost)]);}
function test(){
    let comparisons=0; const random=rng(8382);
    for(let i=0;i<500;i++) {
        const n=random(60),groups=1+random(16),common=random(6),local=random(6),depCost=random(8),rootCost=random(8);
        const c=makeCase('random',{n,groups,common,local,depCost,rootCost,layout:i%2?'striped':'grouped',hintMode:['exact','missing','wrong'][i%3],skew:!!(i%2),seed:i});
        const expected=oracle(c);
        for(const workers of [1,2,4,8])for(const mode of modes){
            const p=plan(c.roots,c.estimates,workers,mode);
            const flat=p.queues.flat().map(r=>r.id).sort((a,b)=>a-b);assert.deepEqual(flat,c.roots.map(r=>r.id));
            const actual=p.queues.flatMap(q=>evaluate(q,c.costs).values).sort((a,b)=>a[0]-b[0]);assert.deepEqual(actual,expected); comparisons+=actual.length;
        }
    }
    console.log(JSON.stringify({cases:500,plans:10000,comparisons,mismatches:0}));
}
async function bench(){
    const workers=Array.from({length:4},()=>new Worker(__filename));
    const run=async(c,mode)=>{
        const start=performance.now();const p=plan(c.roots,c.estimates,workers.length,mode);const planMs=performance.now()-start;
        const results=await Promise.all(workers.map((w,i)=>new Promise((resolve,reject)=>{
            const finish=()=>{clearTimeout(timer);w.off('message',msg);w.off('error',err);w.off('exit',exit);};
            const msg=r=>{finish();resolve(r);};const err=e=>{finish();reject(e);};const exit=c=>err(Error('worker exit '+c));const timer=setTimeout(()=>err(Error('timeout')),30000);
            w.once('message',msg);w.once('error',err);w.once('exit',exit);w.postMessage({roots:p.queues[i],costs:c.costs});
        })));
        const ms=performance.now()-start;
        return {ms,planMs,values:results.flatMap(r=>r.values).sort((a,b)=>a[0]-b[0]),builds:results.reduce((v,r)=>v+r.builds,0),work:results.reduce((v,r)=>v+r.work,0),maxWork:Math.max(...results.map(r=>r.work)),predicted:p.predicted};
    };
    const cases=[makeCase('grouped'),makeCase('striped',{layout:'striped'}),makeCase('common',{common:32,local:4,layout:'striped'}),makeCase('unique',{groups:128,local:2}),makeCase('skewed',{skew:true,layout:'striped'}),makeCase('root-heavy',{depCost:1000,rootCost:120000,skew:true}),makeCase('cheap',{depCost:5,rootCost:5,layout:'striped'}),makeCase('missing-hints',{layout:'striped',hintMode:'missing'}),makeCase('wrong-hints',{layout:'striped',skew:true,hintMode:'wrong'}),makeCase('misleading-hints',{layout:'striped',hintMode:'misleading'}),makeCase('tiny',{n:5,groups:3,depCost:100,rootCost:100})];
    const random=rng(932),results=[];
    try {
        for(const c of cases){const expected=oracle(c);const records=Object.fromEntries(modes.map(m=>[m,{samples:[],planSamples:[]}]));
            for(const m of modes)for(let i=0;i<2;i++)assert.deepEqual((await run(c,m)).values,expected);
            for(let i=0;i<7;i++){const order=[...modes];for(let j=order.length-1;j>0;j--){const k=random(j+1);[order[j],order[k]]=[order[k],order[j]];}for(const mode of order){const r=await run(c,mode);assert.deepEqual(r.values,expected);const rec=records[mode];rec.samples.push(r.ms);rec.planSamples.push(r.planMs);for(const k of ['builds','work','maxWork','predicted'])rec[k]=r[k];}}
            for(const rec of Object.values(records)){rec.medianMs=[...rec.samples].sort((a,b)=>a-b)[3];rec.medianPlanMs=[...rec.planSamples].sort((a,b)=>a-b)[3];}results.push({name:c.name,records});
        }
        console.log(JSON.stringify({node:process.version,workers:4,trials:7,warmups:2,results},null,2));
    }finally{await Promise.all(workers.map(w=>w.terminate()));}
}
if(!isMainThread)parentPort.on('message',({roots,costs})=>parentPort.postMessage(evaluate(roots,costs)));
else if(process.argv[2]==='test')test();
else bench().catch(e=>{console.error(e);process.exitCode=1;});
