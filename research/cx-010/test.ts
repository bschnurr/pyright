import {Engine, Mode, Rule} from './cache';
const modes:Mode[]=['flush','dirty','pull','cutoff'];
let checks=0;
function assert(ok:unknown,msg='assertion'){if(!ok)throw Error(msg);}
function compare(inputs:Map<number,number>, rules:Map<number,Rule>, steps:{edits:[number,number][];roots:number[]}[]){
    const state=new Map(inputs), engines=modes.map(m=>new Engine(m,inputs,rules));
    for(const step of steps){
        for(const [i,v] of step.edits)state.set(i,v);
        for(const e of engines)e.edit(step.edits);
        // Independent non-memoized reference, fresh at every edit.
        const direct=(id:number):number=>state.has(id)?state.get(id)!:rules.get(id)!(direct);
        for(const root of step.roots){const expected=direct(root);for(const e of engines){assert(Object.is(e.get(root),expected),e.mode+' '+root);checks++;}}
    }
}
// Branch switches with equal value, removed edge, absent slot represented by -1,
// transitive validation, duplicate batched edits and change/revert before query.
const inputs=new Map([[0,0],[1,5],[2,5],[3,-1]]);
const rules=new Map<number,Rule>([[4,r=>r(0)?r(2):r(1)],[5,r=>r(4)*2],[6,r=>r(3)===-1?r(5):r(3)]]);
compare(inputs,rules,[{edits:[],roots:[6,5]},{edits:[[0,1]],roots:[6]},{edits:[[1,9]],roots:[6]},{edits:[[2,8]],roots:[6]},{edits:[[3,7]],roots:[6]},{edits:[[2,1]],roots:[6]},{edits:[[3,-1]],roots:[6]},{edits:[[2,8],[2,1]],roots:[6]},{edits:[[2,4]],roots:[]},{edits:[[2,1]],roots:[6]}]);
let seed=8371;const rnd=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);};
for(let i=0;i<300;i++){
    const inputs=new Map(Array.from({length:8},(_,j)=>[j,rnd(7)-3]));const rules=new Map<number,Rule>();
    for(let id=8;id<32;id++) {const a=rnd(id),b=rnd(id),c=rnd(id),op=rnd(4);rules.set(id,r=>op===0?r(a)+r(b):op===1?r(a)%3:op===2?(r(a)>0?r(b):r(c)):Math.max(r(a),r(b)));}
    const steps=Array.from({length:50},()=>({edits:Array.from({length:rnd(4)},()=>[rnd(8),rnd(9)-4] as [number,number]),roots:Array.from({length:rnd(6)},()=>rnd(32))}));
    compare(inputs,rules,steps);
}
for(const mode of modes){
    const e=new Engine(mode,new Map([[0,0],[1,3]]),new Map([[2,(r: (id:number)=>number)=>{if(r(0))throw Error('bad');return r(1); }]]));
    assert(e.get(2)===3);e.edit([[0,1]]);try{e.get(2);throw Error('missed failure');}catch(err){assert((err as Error).message==='bad');}
    e.edit([[1,8],[0,0]]);assert(e.get(2)===8);
    try{e.edit([[1,100],[3,7]]);throw Error('missed invalid edit');}catch(err){assert((err as Error).message==='unknown input');}assert(e.get(2)===8);
    const cycle=new Engine(mode,new Map(),new Map([[0,(r:(id:number)=>number)=>r(1)],[1,(r:(id:number)=>number)=>r(0)]]));
    try{cycle.get(0);throw Error('missed cycle');}catch(err){assert((err as Error).message==='cyclic dependency');}
}
console.log(JSON.stringify({randomGraphs:300,editBatches:15000,answerComparisons:checks,controlModes:4,mismatches:0}));
