import { solve, Mode, Query } from './matrix';
const modes: Mode[] = ['scalar', 'byte', 'byteMask', 'byteCanonical', 'lazyPacked', 'eagerPacked'];
let comparisons = 0,
    queriesChecked = 0;
function check(n: number, m: number, table: (s: number, d: number) => boolean, qs: Query[]) {
    const expected = qs.map((q) => q.source.every((s) => q.destination.some((d) => table(s, d))));
    for (const mode of modes) {
        const seen = new Set<string>();
        const r = solve(mode, n, m, qs, (s, d) => {
            if (mode !== 'scalar') {
                const k = s + ',' + d;
                if (seen.has(k)) throw Error('repeated cached cell');
                seen.add(k);
            }
            return table(s, d);
        });
        if (!r || r.answers.some((v, i) => v !== expected[i]) || r.answers.length !== expected.length)
            throw Error('mismatch ' + mode);
        comparisons += expected.length;
    }
    queriesChecked += expected.length;
}
const subsets = (n: number) =>
    Array.from({ length: 2 ** n }, (_, mask) => Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i)));
let exhaustive = 0;
for (let n = 0; n <= 3; n++)
    for (let m = 0; m <= 3; m++) {
        const qs = subsets(n).flatMap((source) => subsets(m).map((destination) => ({ source, destination })));
        for (let t = 0; t < 2 ** (n * m); t++) {
            check(n, m, (s, d) => !!(t & (1 << (s * m + d))), qs);
            exhaustive++;
        }
    }
let seed = 431;
const rnd = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
};
for (let i = 0; i < 1000; i++) {
    const n = 1 + rnd(16),
        m = 1 + rnd(129);
    const table = Array.from({ length: n * m }, () => rnd(5) === 0);
    const qs = Array.from({ length: 20 }, () => ({
        source: Array.from({ length: rnd(n + 1) }, () => rnd(n)),
        destination: Array.from({ length: m }, (_, j) => j).filter(() => rnd(3) === 0),
    }));
    check(n, m, (s, d) => table[s * m + d], qs);
}
// Explicit sign bit, word boundary, final partial word, and witness reuse.
for (const d of [0, 31, 32, 63, 64, 95, 96, 128])
    check(1, 129, (_s, x) => x === d, [
        { source: [0], destination: [d] },
        { source: [0], destination: Array.from({ length: 129 }, (_, i) => i) },
        { source: [0], destination: [] },
    ]);
for (const mode of modes) {
    const bad = [
        { source: [0], destination: [-1] },
        { source: [0], destination: [1] },
        { source: [1], destination: [0] },
        { source: [0], destination: [0, 0] },
        { source: [0], destination: [NaN] },
    ];
    for (const q of bad)
        if (
            solve(mode, 1, 1, [q], () => {
                throw Error('called on invalid input');
            }) !== undefined
        )
            throw Error('bad input accepted');
    if (solve(mode, 4097, 4097, [], () => true) !== undefined) throw Error('budget');
}
console.log(
    JSON.stringify(
        {
            exhaustiveTables: exhaustive,
            randomTables: 1000,
            boundaryCases: 8,
            queriesChecked,
            comparisons,
            invalidInputControls: 36,
            mismatches: 0,
        },
        null,
        2
    )
);
