import { atom, gate, Expr, evaluateTree, evaluateLazy } from './circuit';
import { evaluateAdaptive } from './adaptive';
import { evaluateAdaptiveEpochs } from './adaptive-epochs';
const out = [];
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
for (const n of [1024, 4096])
    for (const shape of [
        'missEveryPilot',
        'cheapThenShared',
        'manySharedGroups',
        'singleAtomRoots',
        'shortShared',
        'repeatedFalse',
    ]) {
        const prefix = gate('and', range(32).map(atom));
        const groups = range(64).map(() => gate('and', range(32).map(atom)));
        const short = gate('and', [atom(0), atom(1)]);
        const roots: Expr[] = range(n).map((i) => {
            const clone = () => gate('and', range(32).map(atom));
            let sub: Expr = prefix;
            switch (shape) {
                case 'missEveryPilot':
                    sub = i % 256 < 16 ? clone() : prefix;
                    break;
                case 'cheapThenShared':
                    if (i < n / 2) return atom(32 + n * 32 + i);
                    break;
                case 'manySharedGroups':
                    sub = groups[i % 64];
                    break;
                case 'singleAtomRoots':
                    return atom(32 + n * 32 + i);
                case 'shortShared':
                    sub = short;
                    break;
                case 'repeatedFalse':
                    sub = prefix;
                    break;
                case 'unique':
                    sub = gate(
                        'and',
                        range(32).map((j) => atom(32 + i * 32 + j))
                    );
                    break;
                case 'lateShare':
                    sub = i < 16 ? clone() : prefix;
                    break;
                case 'pilotOnly':
                    sub = i < 16 ? prefix : clone();
                    break;
                case 'deepShare':
                    sub = gate('and', [prefix]);
                    break;
                case 'mixed':
                    sub = i % 4 === 0 ? clone() : prefix;
                    break;
            }
            return gate('and', [sub, atom(32 + n * 32 + i)]);
        });
        const atomCount = 32 + n * 33;
        const read = (i: number) => shape !== 'repeatedFalse' || i !== 31;
        const methods = [
            () => evaluateTree(roots, atomCount, read, true),
            () => evaluateLazy(roots, atomCount, read),
            () => evaluateAdaptive(roots, atomCount, read),
            () => evaluateAdaptiveEpochs(roots, atomCount, read),
        ];
        const labels = ['atomMemo', 'lazyIdentity', 'adaptive', 'epochs'];
        const samples = methods.map(() => [] as number[]);
        const reps = n === 1024 ? 12 : 4;
        for (let w = 0; w < 3; w++) for (const f of methods) for (let i = 0; i < reps; i++) f();
        for (let t = 0; t < 9; t++)
            for (let j = 0; j < methods.length; j++) {
                const k = (t + j) % methods.length;
                const start = performance.now();
                for (let i = 0; i < reps; i++) methods[k]();
                samples[k].push((performance.now() - start) / reps);
            }
        out.push({
            n,
            shape,
            stats: Object.fromEntries(labels.map((l, i) => [l, methods[i]().stats])),
            medianMs: Object.fromEntries(labels.map((l, i) => [l, [...samples[i]].sort((a, b) => a - b)[4]])),
            samplesMs: Object.fromEntries(labels.map((l, i) => [l, samples[i]])),
        });
    }
console.log(JSON.stringify(out, null, 2));
