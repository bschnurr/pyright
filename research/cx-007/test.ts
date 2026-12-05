import { atom, gate, constant, Expr, evaluateTree } from './circuit';
import { evaluateAdaptive, defaults } from './adaptive';
import { evaluateAdaptiveEpochs } from './adaptive-epochs';
let seed = 123456;
function rand(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
}
let checked = 0,
    activated = 0;
function check(roots: Expr[], n: number, mask: number, forced = false) {
    const a: number[] = [],
        b: number[] = [];
    const read = (id: number) => (mask & (1 << id % 24)) !== 0;
    const expected = evaluateTree(
        roots,
        n,
        (id) => {
            a.push(id);
            return read(id);
        },
        true
    );
    const actual = evaluateAdaptive(
        roots,
        n,
        (id) => {
            b.push(id);
            return read(id);
        },
        forced ? { ...defaults, minRoots: 1, pilotRoots: 4, minRepeats: 2, minSavedVisits: 1 } : defaults
    );
    if (JSON.stringify(expected.values) !== JSON.stringify(actual.values) || JSON.stringify(a) !== JSON.stringify(b))
        throw Error('parity mismatch');
    const c: number[] = [];
    const epoch = evaluateAdaptiveEpochs(
        roots,
        n,
        (id) => {
            c.push(id);
            return read(id);
        },
        forced ? { ...defaults, minRoots: 1, pilotRoots: 4, minRepeats: 2, minSavedVisits: 1 } : defaults
    );
    if (JSON.stringify(expected.values) !== JSON.stringify(epoch.values) || JSON.stringify(a) !== JSON.stringify(c))
        throw Error('epoch parity mismatch');
    if (actual.stats.selectedGates) activated++;
    checked++;
    return actual.stats;
}
for (let i = 0; i < 3000; i++) {
    const pool: Expr[] = Array.from({ length: 8 }, (_, j) => atom(j));
    pool.push(constant(false), constant(true));
    for (let j = 0; j < 16; j++)
        pool.push(
            gate(
                rand(2) ? 'and' : 'or',
                Array.from({ length: rand(5) }, () => pool[rand(pool.length)])
            )
        );
    const shared = pool[pool.length - 1];
    const roots = Array.from({ length: 1 + rand(64) }, () =>
        gate(rand(2) ? 'and' : 'or', [shared, pool[rand(pool.length)]])
    );
    for (let m = 0; m < 8; m++) check(roots, 8, rand(256), true);
}
const wide = gate(
    'and',
    Array.from({ length: 24 }, (_, i) => atom(i))
);
const shared = Array.from({ length: 1024 }, () => gate('and', [wide, atom(0)]));
if (!check(shared, 24, 0xffffff).selectedGates) throw Error('expected activation');
if (check(shared, 24, 0).selectedGates) throw Error('cheap failure should decline');
check([], 24, 0);
check(shared.slice(0, 32), 24, 0xffffff);
check(
    Array.from({ length: 1024 }, () =>
        gate('and', [
            gate(
                'and',
                Array.from({ length: 24 }, (_, i) => atom(i))
            ),
        ])
    ),
    24,
    0xffffff
);
const clone = () =>
    gate(
        'and',
        Array.from({ length: 24 }, (_, i) => atom(i))
    );
const late = Array.from({ length: 1024 }, (_, i) => gate('and', [i < 256 ? clone() : wide]));
check(late, 24, 0xffffff);
if (evaluateAdaptiveEpochs(late, 24, () => true).stats.gateHits === 0) throw Error('late phase not discovered');
if (evaluateAdaptive(late, 24, () => true).stats.gateHits !== 0) throw Error('expected first pilot decline');
console.log(JSON.stringify({ checked, comparisons: 2 * checked, activated, mismatches: 0 }, null, 2));
