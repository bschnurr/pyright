// Standalone research model: fixed node universe, synchronous pure DAG queries.
// Values are immutable numbers. Every observable dependency MUST be read().
export type Rule = (read: (id: number) => number) => number;
export type Mode = 'flush' | 'dirty' | 'pull' | 'cutoff';
export interface Stats { edits:number; reads:number; hits:number; checks:number; computes:number; invalidated:number; reverseVisits:number; edges:number }
interface Entry { value:number; version:number; deps:Map<number,number>; checked:number; dirty:boolean }
export class Engine {
    readonly stats:Stats = {edits:0,reads:0,hits:0,checks:0,computes:0,invalidated:0,reverseVisits:0,edges:0};
    private readonly inputs = new Map<number,Entry>();
    private readonly rules:Map<number,Rule>;
    private readonly cache = new Map<number,Entry>();
    private readonly reverse = new Map<number,Set<number>>();
    private readonly pending = new Set<number>();
    private readonly emptyDeps = new Map<number,number>();
    private revision = 0;
    private clock = 0;
    constructor(readonly mode:Mode, inputs:ReadonlyMap<number,number>, rules:ReadonlyMap<number,Rule>) {
        this.rules=new Map(rules);
        for (const [id,v] of inputs) {
            if(rules.has(id)) throw Error('input/rule overlap');
            this.inputs.set(id,{value:v,version:++this.clock,deps:new Map(),checked:0,dirty:false});
        }
    }
    // Edits are atomic batches, last value wins; absent values must use explicit
    // versioned sentinel inputs. A rule may not edit during computation.
    edit(changes:readonly (readonly [number,number])[]) {
        if(this.pending.size) throw Error('edit during query');
        const final = new Map(changes);
        for(const id of final.keys()) if(!this.inputs.has(id)) throw Error('unknown input');
        const changed:number[]=[];
        for(const [id,v] of final) if(!Object.is(this.inputs.get(id)!.value,v)) changed.push(id);
        if(!changed.length)return;
        this.revision++; this.stats.edits++;
        for(const id of changed) {
            const value=final.get(id)!;
            this.inputs.set(id,{value,version:++this.clock,deps:new Map(),checked:this.revision,dirty:false});
        }
        if(this.mode==='flush') {
            this.stats.invalidated+=this.cache.size; this.cache.clear();
        } else if(this.mode!=='pull') {
            const q=[...changed];
            for(let i=0;i<q.length;i++)for(const parent of this.reverse.get(q[i])??[]) {
                this.stats.reverseVisits++;
                const e=this.cache.get(parent)!;
                if(!e.dirty){e.dirty=true;this.stats.invalidated++;q.push(parent);}
            }
        }
    }
    get(id:number):number {return this.ensure(id).value;}
    private ensure(id:number):Entry {
        this.stats.reads++;
        if(this.pending.has(id))throw Error('cyclic dependency');
        const old=this.cache.get(id);
        const input=this.inputs.get(id);if(input)return input;
        const rule=this.rules.get(id);if(!rule)throw Error('unknown node');
        if(old && (this.mode==='pull' ? old.checked===this.revision : !old.dirty)) {this.stats.hits++;return old;}
        this.pending.add(id);
        try {
            if(old && (this.mode==='pull'||this.mode==='cutoff')) {
                let unchanged=true;
                for(const [dep,version] of old.deps) {
                    this.stats.checks++;
                    if(this.ensure(dep).version!==version){unchanged=false;break;}
                }
                if(unchanged){old.checked=this.revision;old.dirty=false;this.stats.hits++;return old;}
            }
            const deps=this.mode==='flush'?this.emptyDeps:new Map<number,number>();
            this.stats.computes++;
            const value=this.mode==='flush'
                ? rule(dep=>this.ensure(dep).value)
                : rule(dep=>{const e=this.ensure(dep);deps.set(dep,e.version);return e.value;});
            // Publish only successful evaluations. Version is semantic output,
            // not the count of executions. Update dynamic edges even if output
            // is equal: a different dependency set can govern future edits.
            const version=old&&Object.is(old.value,value)?old.version:++this.clock;
            if(this.mode==='dirty'||this.mode==='cutoff'){
                for(const dep of old?.deps.keys()??[]){
                    if(!deps.has(dep)){const users=this.reverse.get(dep)!;users.delete(id);if(!users.size)this.reverse.delete(dep);this.stats.edges--;}
                }
                for(const dep of deps.keys())if(!old?.deps.has(dep)){
                    let users=this.reverse.get(dep);if(!users){users=new Set();this.reverse.set(dep,users);}
                    users.add(id);this.stats.edges++;
                }
            }
            const next={value,version,deps,checked:this.revision,dirty:false};
            this.cache.set(id,next);return next;
        } finally {this.pending.delete(id);}
    }
}
