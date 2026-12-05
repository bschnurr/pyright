import { Shape, Comparison, compareBatch, createInterner, Stats } from './intern';
const leaf = (declaration: number, instance = true): Shape => ({ declaration, instance, args: [] });
const wrap = (args: readonly Shape[], declaration = 99): Shape => ({ declaration, instance: true, args });
const stats = (): Stats => ({ visits: 0, hits: 0, interned: 0, declined: 0 });
function assert(ok: unknown) {
    if (!ok) throw Error('test failed');
}
let checks = 0;
function check(pairs: Comparison[], budget?: number) {
    const expected = compareBatch('recursive', pairs).answers;
    for (const mode of ['pairMemo', 'intern'] as const) {
        const got = compareBatch(mode, pairs, budget).answers;
        assert(got.length === expected.length && got.every((v, i) => v === expected[i]));
        checks += got.length;
    }
}
const leaves = [leaf(0), leaf(0, false), leaf(1), leaf(1, false)];
const shapes = [...leaves, ...leaves.map((x) => wrap([x])), ...leaves.flatMap((a) => leaves.map((b) => wrap([a, b])))];
check(shapes.flatMap((left) => shapes.map((right) => ({ left, right }))));
let seed = 42;
function random(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
}
function tree(depth: number): Shape {
    return depth === 0 || random(3) === 0
        ? leaf(random(5), !!random(2))
        : wrap(
              Array.from({ length: 1 + random(3) }, () => tree(depth - 1)),
              random(5)
          );
}
function clone(x: Shape): Shape {
    return { declaration: x.declaration, instance: x.instance, args: x.args.map(clone) };
}
for (let i = 0; i < 2000; i++) {
    const a = tree(5),
        b = clone(a),
        c = tree(5);
    check(
        [
            { left: a, right: b },
            { left: a, right: c },
            { left: b, right: a },
            { left: b, right: c },
            { left: a, right: a },
        ],
        i % 3 === 0 ? 1 : undefined
    );
}
const cyclic: { declaration: number; instance: boolean; args: Shape[] } = { declaration: 0, instance: true, args: [] };
cyclic.args.push(cyclic);
assert(createInterner(stats()).intern(cyclic) === undefined);
assert(createInterner(stats()).intern(leaf(-1)) === undefined);
let deep = leaf(1);
for (let i = 0; i < 70; i++) deep = wrap([deep]);
assert(createInterner(stats()).intern(deep) === undefined);
check([{ left: deep, right: clone(deep) }]);
console.log(JSON.stringify({ checks, declineControls: 3, mismatches: 0 }));
