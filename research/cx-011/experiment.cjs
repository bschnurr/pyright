'use strict';
const assert = require('node:assert/strict');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');
const os = require('node:os');
// Pure numeric summaries, not native Pyright objects.
function compute(id, cost) {
    let v = id | 0;
    for (let i = 0; i < cost; i++) v = (Math.imul(v ^ i, 1664525) + 1013904223) | 0;
    return v;
}
function task({ phase, roots = [], keys = [], summaries = [], depCost, rootCost }) {
    const cache = new Map(summaries);
    let builds = 0;
    function read(id) {
        if (!cache.has(id)) {
            if (phase === 'published') throw Error('missing dependency');
            cache.set(id, compute(id, depCost)); builds++;
        }
        return cache.get(id);
    }
    if (phase === 'build') return { summaries: keys.map(id => [id, read(id)]), builds };
    return { values: roots.map(({ id, deps }) => [id, compute(deps.reduce((v,d) => (v+read(d))|0,id), rootCost)]), builds };
}
if (!isMainThread) {
    parentPort.on('message', t => {
        try { parentPort.postMessage({ result: task(t) }); }
        catch (e) { parentPort.postMessage({ error: String(e) }); }
    });
} else {
    class Pool {
        constructor(n) { this.workers = Array.from({length:n}, () => { const w = new Worker(__filename); w.on('error',()=>{}); return w; }); }
        async phase(tasks) {
            assert.equal(tasks.length,this.workers.length);
            return Promise.all(tasks.map((t,i) => new Promise((resolve,reject) => {
                const w=this.workers[i];
                const cleanup=()=>{clearTimeout(timer);w.off('message',msg);w.off('error',fail);w.off('exit',exit);};
                const fail=e=>{cleanup();reject(e);};
                const exit=c=>fail(Error('worker exited: '+c));
                const msg=m=>{cleanup();m.error?reject(Error(m.error)):resolve(m.result);};
                const timer=setTimeout(()=>fail(Error('timeout')),30000);
                w.once('message',msg);w.once('error',fail);w.once('exit',exit);
                try{w.postMessage(t);}catch(e){fail(e);}
            })));
        }
        async close(){await Promise.all(this.workers.map(w=>w.terminate()));}
    }
    function partition(xs,n,affinity){const a=Array.from({length:n},()=>[]);xs.forEach((x,i)=>a[affinity?Math.floor(i*n/xs.length):i%n].push(x));return a;}
    function makeCase(name,n,groups,common,local,depCost,rootCost){
        const roots=Array.from({length:n},(_,id)=>({id,deps:[...Array.from({length:common},(_,i)=>i),...Array.from({length:local},(_,i)=>common+Math.floor(id*groups/n)*local+i)]}));
        return {name,roots,depCost,rootCost};
    }
    function oracle(c){return c.roots.map(({id,deps})=>[id,compute(deps.reduce((v,d)=>(v+compute(d,c.depCost))|0,id),c.rootCost)]);}
    async function evaluate(pool,c,mode){
        const n=pool.workers.length, roots=partition(c.roots,n,mode!=='scattered'), base={depCost:c.depCost,rootCost:c.rootCost};
        let builds=0,published=0,output;
        if(mode==='shared'){
            const keys=[...new Set(c.roots.flatMap(r=>r.deps))];
            const completed=await pool.phase(partition(keys,n,false).map(keys=>({...base,phase:'build',keys})));
            const table=new Map(completed.flatMap(r=>r.summaries));assert.equal(table.size,keys.length);
            builds=completed.reduce((v,r)=>v+r.builds,0);
            output=await pool.phase(roots.map(rs=>{
                const deps=[...new Set(rs.flatMap(r=>r.deps))];published+=deps.length;
                return {...base,phase:'published',roots:rs,summaries:deps.map(d=>[d,table.get(d)])};
            }));
        }else output=await pool.phase(roots.map(rs=>({...base,phase:'local',roots:rs})));
        return {values:output.flatMap(r=>r.values).sort((a,b)=>a[0]-b[0]),builds:builds+output.reduce((v,r)=>v+r.builds,0),published};
    }
    let seed=8251;
    function rand(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);}
    function shuffle(a){const r=[...a];for(let i=r.length-1;i>0;i--){const j=rand(i+1);[r[i],r[j]]=[r[j],r[i]];}return r;}
    const modes=['scattered','affinity','shared'];
    async function test(){
        let checks=0;
        for(const n of [1,2,4]){
            const p=new Pool(n);
            try{
                for(let i=0;i<48;i++){
                    const c=makeCase('random',rand(80),1+rand(20),rand(8),rand(8),rand(20),rand(20)),expected=oracle(c);
                    for(const mode of modes){const r=await evaluate(p,c,mode);assert.deepEqual(r.values,expected);const unique=new Set(c.roots.flatMap(r=>r.deps)).size;assert.ok(r.builds>=unique&&r.builds<=unique*n);if(mode==='shared')assert.equal(r.builds,unique);checks+=expected.length;}
                }
                await assert.rejects(p.phase(Array.from({length:n},()=>({phase:'published',roots:[{id:1,deps:[999]}],depCost:1,rootCost:1}))),/missing dependency/);
                // Failed phase is terminal for this pool. Other replies may still be in flight.
            }finally{await p.close();}
        }
        console.log(JSON.stringify({cases:144,strategies:3,rootComparisons:checks,missingSummaryControls:3,mismatches:0}));
    }
    async function bench(){
        const cases=[makeCase('global-expensive',128,8,32,4,160000,2000),makeCase('group-local-expensive',128,8,0,8,160000,2000),makeCase('global-cheap',128,8,32,4,10,10),makeCase('root-heavy',128,8,8,4,1000,100000),makeCase('unique-deps',128,128,0,2,10000,2000),makeCase('tiny',8,2,4,2,100,100)];
        const results=[];
        for(const n of [1,2,4]){
            const p=new Pool(n);
            try{for(const c of cases){
                const expected=oracle(c),records=Object.fromEntries(modes.map(m=>[m,{samples:[]}]));
                for(const mode of modes)for(let i=0;i<2;i++)await evaluate(p,c,mode);
                for(let i=0;i<7;i++)for(const mode of shuffle(modes)){const start=performance.now(),r=await evaluate(p,c,mode),ms=performance.now()-start;assert.deepEqual(r.values,expected);Object.assign(records[mode],{builds:r.builds,published:r.published});records[mode].samples.push(ms);}
                for(const r of Object.values(records))r.medianMs=[...r.samples].sort((a,b)=>a-b)[3];
                results.push({workers:n,case:c.name,records});
            }}finally{await p.close();}
        }
        const cold=[],expected=oracle(cases[0]);
        for(const mode of ['affinity','shared'])for(let i=0;i<3;i++){const start=performance.now(),p=new Pool(4);try{assert.deepEqual((await evaluate(p,cases[0],mode)).values,expected);}finally{await p.close();}cold.push({mode,ms:performance.now()-start});}
        console.log(JSON.stringify({node:process.version,availableParallelism:os.availableParallelism(),warmups:2,trials:7,results,cold},null,2));
    }
    (process.argv[2]==='test'?test():bench()).catch(e=>{console.error(e);process.exitCode=1;});
}
