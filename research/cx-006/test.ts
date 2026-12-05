import { atom, gate, constant, compile, evaluate, evaluateTree, evaluateLazy, Expr } from './circuit';
function check(condition: unknown, message: string) {
    if (!condition) throw Error(message);
}
let cases = 0,
    assignments = 0;
function compare(roots: Expr[], n: number, vectors: boolean[][]) {
    const p = compile(roots, n);
    if (!p) throw Error('unexpected decline');
    cases++;
    for (const v of vectors) {
        const expected = JSON.stringify(evaluateTree(roots, n, (i) => v[i], false).values);
        const a = evaluate(p, (i) => v[i]);
        const b = evaluateTree(roots, n, (i) => v[i], true);
        check(
            JSON.stringify(a.values) === expected &&
                JSON.stringify(b.values) === expected &&
                JSON.stringify(evaluateLazy(roots, n, (i) => v[i]).values) === expected,
            'mismatch'
        );
        check(a.stats.atomReads <= b.stats.atomReads, 'unexpected extra atom read');
        assignments++;
    }
}
const leaves = [constant(false), constant(true), atom(0), atom(1)];
const small = [...leaves];
for (const op of ['and', 'or'] as const) for (const a of leaves) for (const b of leaves) small.push(gate(op, [a, b]));
const vectors = [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
];
for (const op of ['and', 'or'] as const)
    for (const a of small) for (const b of small) compare([gate(op, [a, b]), a, b], 2, vectors);
let seed = 87342;
function rand(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
}
function tree(d: number): Expr {
    if (!d || rand(4) === 0) return rand(4) === 0 ? constant(!!rand(2)) : atom(rand(8));
    return gate(
        rand(2) ? 'and' : 'or',
        Array.from({ length: rand(5) }, () => tree(d - 1))
    );
}
for (let i = 0; i < 3000; i++) {
    const t = tree(5);
    compare(
        [t, tree(5), t, gate('and', [t, t])],
        8,
        Array.from({ length: 8 }, () => Array.from({ length: 8 }, () => !!rand(2)))
    );
}
const cycle: { op: 'and'; children: Expr[] } = { op: 'and', children: [] };
cycle.children.push(cycle);
check(compile([cycle], 0) === undefined, 'cycle');
check(compile([gate('or', [constant(true), atom(5)])], 2) === undefined, 'absorbed invalid atom');
check(compile([gate('and', [atom(0), atom(1)])], 2, 2) === undefined, 'budget');
let deep: Expr = atom(0);
for (let i = 0; i < 130; i++) deep = gate('and', [deep]);
check(compile([deep], 1) === undefined, 'depth');
check(compile([], 0)?.roots.length === 0, 'empty');
console.log(JSON.stringify({ cases, assignments, declineControls: 4, emptyControls: 1, mismatches: 0 }));
