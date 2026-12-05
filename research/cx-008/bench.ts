import { solve, Mode, Query, Relation } from './matrix';
const modes: Mode[] = ['scalar', 'byte', 'byteMask', 'byteCanonical', 'lazyPacked', 'eagerPacked'];
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
let seed = 8624;
const rnd = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
};
function shuffled<T>(arr: readonly T[]) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = rnd(i + 1);
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}
interface Work {
    name: string;
    n: number;
    m: number;
    qs: Query[];
    relation: Relation;
}
const works: Work[] = [];
function full(name: string, n: number, m: number, q: number, relation: Relation) {
    const source = range(n),
        destination = range(m);
    works.push({ name, n, m, qs: Array.from({ length: q }, () => ({ source, destination })), relation });
}
full('wide-late-1', 64, 512, 1, (_s, d) => d === 511);
full('wide-late-8', 64, 512, 8, (_s, d) => d === 511);
full('wide-late-64', 64, 512, 64, (_s, d) => d === 511);
full('wide-early-64', 64, 512, 64, (_s, d) => d === 0);
full('wide-reject-64', 64, 512, 64, () => false);
full('narrow-late-64', 64, 8, 64, (_s, d) => d === 7);
full('wide-different-witness-64', 64, 512, 64, (s, d) => d === 511 - s * 7);
const n = 64,
    m = 512;
const source = range(n);
works.push({
    name: 'sparse-distinct-masks',
    n,
    m,
    qs: Array.from({ length: 64 }, (_, i) => ({
        source,
        destination: range(8)
            .map((j) => (i * 17 + j * 61) % m)
            .sort((a, b) => a - b),
    })),
    relation: (s, d) => (d + s) % 3 === 0,
});
works.push({
    name: 'dense-distinct-masks',
    n,
    m,
    qs: Array.from({ length: 64 }, () => ({ source, destination: range(m).filter(() => rnd(4) !== 0) })),
    relation: (_s, d) => d >= 480,
});
const sharedMasks = range(8).map((i) => range(m).filter((d) => d % 8 !== i));
works.push({
    name: 'dense-8-shared-masks',
    n,
    m,
    qs: Array.from({ length: 128 }, (_, i) => ({ source, destination: sharedMasks[i % 8] })),
    relation: (s, d) => d === 500 + (s % 12) || d === 480 + (s % 12),
});
// Deliberately more expensive pure predicate; this is not a measured Pyright cost.
const costly = (s: number, d: number) => {
    let v = (s * 513 + d + 1) >>> 0;
    for (let i = 0; i < 64; i++) v = (Math.imul(v, 1664525) + 1013904223) >>> 0;
    return (v & 127) === 42;
};
full('costly-1', 64, 512, 1, costly);
full('costly-64', 64, 512, 64, costly);
// Holdout shapes chosen to challenge identity-cache and packed-mask assumptions.
works.push({
    name: 'wide-cloned-masks',
    n,
    m,
    qs: Array.from({ length: 64 }, () => ({ source, destination: range(m) })),
    relation: (_s, d) => d === 511,
});
works.push({
    name: 'wide-sparse-domain',
    n: 64,
    m: 4096,
    qs: Array.from({ length: 64 }, (_, i) => ({
        source,
        destination: range(4)
            .map((j) => (i * 17 + j * 991) % 4096)
            .sort((a, b) => a - b),
    })),
    relation: (s, d) => (d + s) % 3 === 0,
});
works.push({
    name: 'wide-alternating-rejections',
    n,
    m,
    qs: Array.from({ length: 64 }, (_, i) => ({ source, destination: range(m).filter((d) => d % 2 === i % 2) })),
    relation: (_s, d) => d === 511,
});
const results = [];
for (const w of works) {
    const data: Record<string, { ms: number[]; stats: unknown }> = {};
    const expected = solve('scalar', w.n, w.m, w.qs, w.relation)!.answers;
    for (const mode of modes) {
        data[mode] = { ms: [], stats: undefined };
        for (let i = 0; i < 4; i++) solve(mode, w.n, w.m, w.qs, w.relation);
    }
    for (let trial = 0; trial < 9; trial++)
        for (const mode of shuffled(modes)) {
            const start = performance.now();
            const r = solve(mode, w.n, w.m, w.qs, w.relation)!;
            const elapsed = performance.now() - start;
            if (r.answers.some((v, i) => v !== expected[i])) throw Error('benchmark mismatch');
            data[mode].ms.push(elapsed);
            data[mode].stats = r.stats;
        }
    const summary = Object.fromEntries(
        modes.map((mode) => [
            mode,
            {
                medianMs: [...data[mode].ms].sort((a, b) => a - b)[4],
                samplesMs: data[mode].ms,
                stats: data[mode].stats,
            },
        ])
    );
    results.push({ name: w.name, n: w.n, m: w.m, queries: w.qs.length, summary });
}
console.log(
    JSON.stringify(
        {
            warmups: 4,
            trials: 9,
            timing: 'end-to-end per batch; validation, mask construction, stats, row allocation included; query inputs and predicate setup excluded',
            results,
        },
        null,
        2
    )
);
