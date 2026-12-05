import {Engine,Mode,Rule} from './cache';
const modes:Mode[]=['flush','dirty','pull','cutoff'];
const range=(n:number)=>Array.from({length:n},(_,i)=>i);
let seed=11;function shuffle<T>(xs:T[]){const a=[...xs];for(let i=a.length-1;i>0;i--){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const j=seed%(i+1);[a[i],a[j]]=[a[j],a[i]];}return a;}
type Step={edits:[number,number][]; roots:number[]};
const work=(x:number,cost:number)=>{let v=x|0;for(let i=0;i<cost;i++)v=Math.imul(v^i,1664525)+1013904223|0;return v;};
function scenario(name:string,n:number,cost:number,kind:string){
    // n inputs, one shared config, n summaries, n consumers. Every consumer
    // reads its own summary plus global config. Summary maps bodies to public shape.
    const inputs=new Map(range(n+1).map(i=>[i,0]));const rules=new Map<number,Rule>();
    for(let i=0;i<n;i++){
        rules.set(n+1+i,r=>kind==='fanout'?r(0)%2:r(i)%2);
        rules.set(2*n+1+i,r=>work(r(n+1+(kind.startsWith('shared-')?0:i))+r(n),cost));
    }
    const roots=range(n).map(i=>2*n+1+i);
    const steps:Step[]=range(40).map(i=>({
        edits: kind==='cold'?[]:kind==='global'?[[n,i+1]]:kind==='noop'?[[0,0]]:kind==='fanout'||kind==='shared-same'?[[0,2*(i+1)]]:kind==='shared-change'?[[0,i+1]]:kind==='body'?[[i%n,2*(i+1)]]:[[i%n,i+1]],
        roots:kind==='unused'?[roots[n-1]]:kind==='cold'?(i===0?roots:[]):roots
    }));
    return {name,inputs,rules,roots,steps,cost};
}
const cases=[scenario('body-only',1024,128,'body'),scenario('fanout-same-summary',1024,128,'fanout'),scenario('sparse-public-edits',1024,128,'sparse'),scenario('global-change',1024,128,'global'),scenario('unused-dirty',1024,128,'unused'),scenario('no-op-edits',1024,128,'noop'),scenario('cold-only',1024,128,'cold'),scenario('cheap-body-only',1024,0,'body'),scenario('cheap-global',1024,0,'global'),scenario('shared-summary-unchanged',512,2048,'shared-same'),scenario('shared-summary-changed',512,2048,'shared-change')];
function run(c:typeof cases[number],mode:Mode){const e=new Engine(mode,c.inputs,c.rules);let checksum=0;for(const root of c.roots)checksum=(checksum+e.get(root))|0;for(const step of c.steps){e.edit(step.edits);for(const root of step.roots)checksum=(checksum+e.get(root))|0;}return {checksum,stats:e.stats};}
const results=[];
for(const c of cases){const reference=run(c,'flush').checksum;const records=Object.fromEntries(modes.map(m=>[m,{samples:[] as number[],stats:run(c,m).stats}]));for(const m of modes)for(let i=0;i<3;i++)run(c,m);for(let t=0;t<7;t++)for(const mode of shuffle(modes)){const start=performance.now();const r=run(c,mode);const ms=performance.now()-start;if(r.checksum!==reference)throw Error('mismatch');records[mode].samples.push(ms);}results.push({name:c.name,cost:c.cost,steps:c.steps.length,strategies:Object.fromEntries(modes.map(m=>[m,{medianMs:[...records[m].samples].sort((a,b)=>a-b)[3],...records[m]}]))});}
console.log(JSON.stringify({warmups:3,trials:7,results},null,2));
