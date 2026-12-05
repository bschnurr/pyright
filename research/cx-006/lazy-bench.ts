import { atom, gate, compile, evaluate, evaluateTree, evaluateLazy, Expr } from './circuit';
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const out = [];
for (const size of [16, 256, 1024])
    for (const sharedIdentity of [false, true])
        for (const earlyFail of [false, true]) {
            const prefix = gate('and', range(32).map(atom));
            const roots: Expr[] = range(size).map((i) =>
                gate('and', [sharedIdentity ? prefix : gate('and', range(32).map(atom)), atom(32 + i)])
            );
            const n = 32 + size,
                read = (i: number) => !earlyFail || i !== 0;
            const plan = compile(roots, n)!;
            const methods = [
                () => evaluateTree(roots, n, read, true),
                () => evaluateLazy(roots, n, read),
                () => evaluate(plan, read),
            ];
            const labels = ['atomMemo', 'lazyIdentity', 'dagWarm'];
            const samples = methods.map(() => [] as number[]);
            const rep = size <= 16 ? 300 : size <= 256 ? 50 : 20;
            for (let i = 0; i < 3; i++) for (const f of methods) for (let r = 0; r < rep; r++) f();
            for (let t = 0; t < 9; t++)
                for (let j = 0; j < methods.length; j++) {
                    const i = (j + t) % methods.length;
                    const start = performance.now();
                    for (let r = 0; r < rep; r++) methods[i]();
                    samples[i].push((performance.now() - start) / rep);
                }
            out.push({
                size,
                sharedIdentity,
                earlyFail,
                stats: Object.fromEntries(labels.map((l, i) => [l, methods[i]().stats])),
                medianMs: Object.fromEntries(labels.map((l, i) => [l, [...samples[i]].sort((a, b) => a - b)[4]])),
                samplesMs: Object.fromEntries(labels.map((l, i) => [l, samples[i]])),
            });
        }
console.log(JSON.stringify(out, null, 2));
