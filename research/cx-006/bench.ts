import { atom, gate, compile, evaluate, evaluateTree, Expr } from './circuit';
const median = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
const cases: { name: string; roots: Expr[]; n: number; value: (i: number) => boolean }[] = [];
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
for (const size of [16, 256, 1024]) {
    cases.push({
        name: 'shared-' + size,
        roots: range(size).map((i) => gate('and', [gate('and', range(32).map(atom)), atom(32 + i)])),
        n: 32 + size,
        value: () => true,
    });
    cases.push({
        name: 'unique-' + size,
        roots: range(size).map((i) =>
            gate(
                'and',
                range(32).map((j) => atom(i * 32 + j))
            )
        ),
        n: size * 32,
        value: () => true,
    });
    cases.push({
        name: 'early-fail-' + size,
        roots: range(size).map((i) =>
            gate('and', [
                atom(0),
                gate(
                    'and',
                    range(32).map((j) => atom(1 + i * 32 + j))
                ),
            ])
        ),
        n: 1 + size * 32,
        value: (i) => i !== 0,
    });
}
cases.push({
    name: 'duplicate-gates',
    roots: range(256).map((i) => gate('and', [...range(8).map(() => gate('or', [atom(0), atom(1)])), atom(2 + i)])),
    n: 258,
    value: (i) => i !== 0,
});
const out = [];
for (const c of cases) {
    const p = compile(c.roots, c.n);
    if (!p) throw Error('decline');
    const funcs = [
        () => evaluateTree(c.roots, c.n, c.value, false),
        () => evaluateTree(c.roots, c.n, c.value, true),
        () => evaluate(p, c.value),
        () => evaluate(compile(c.roots, c.n)!, c.value),
        () => compile(c.roots, c.n),
    ];
    const labels = ['tree', 'atomMemo', 'dagWarm', 'dagCold', 'compile'];
    const repetitions = c.roots.length <= 16 ? 100 : c.roots.length <= 256 ? 10 : 3;
    const samples = funcs.map(() => [] as number[]);
    for (let warm = 0; warm < 3; warm++) for (const f of funcs) for (let i = 0; i < repetitions; i++) f();
    for (let trial = 0; trial < 9; trial++)
        for (let j = 0; j < funcs.length; j++) {
            const k = (j + trial) % funcs.length;
            const start = performance.now();
            for (let i = 0; i < repetitions; i++) funcs[k]();
            samples[k].push((performance.now() - start) / repetitions);
        }
    out.push({
        name: c.name,
        roots: c.roots.length,
        atomCount: c.n,
        nodes: p.nodes.length,
        inputVisits: p.inputVisits,
        stats: { tree: funcs[0](), atomMemo: funcs[1](), dag: funcs[2]() },
        medianMs: Object.fromEntries(labels.map((l, i) => [l, median([...samples[i]])])),
        samplesMs: Object.fromEntries(labels.map((l, i) => [l, samples[i]])),
        repetitions,
    });
}
console.log(JSON.stringify(out, null, 2));
