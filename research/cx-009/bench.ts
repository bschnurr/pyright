import { Shape, Comparison, Mode, compareBatch } from './intern';
const leaf = (declaration: number): Shape => ({ declaration, instance: true, args: [] });
function chain(id: number, depth: number): Shape {
    let t = leaf(id);
    for (let i = 0; i < depth; i++) t = { declaration: 100 + i, instance: true, args: [t] };
    return t;
}
const modes: Mode[] = ['recursive', 'pairMemo', 'intern'];
let seed = 7;
function shuffle<T>(a: readonly T[]) {
    const r = [...a];
    for (let i = r.length - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const j = seed % (i + 1);
        [r[i], r[j]] = [r[j], r[i]];
    }
    return r;
}
const results = [];
for (const depth of [2, 16, 32])
    for (const shape of ['samePair', 'crossProduct', 'cloned', 'earlyNegative', 'lateNegative']) {
        const left = Array.from({ length: 64 }, () => chain(1, depth));
        const right = Array.from({ length: 64 }, () => chain(shape === 'lateNegative' ? 2 : 1, depth));
        const pairs: Comparison[] = Array.from({ length: 4096 }, (_, i) => ({
            left: shape === 'samePair' ? left[0] : shape === 'cloned' ? chain(1, depth) : left[i >>> 6],
            right:
                shape === 'samePair'
                    ? right[0]
                    : shape === 'cloned'
                    ? chain(1, depth)
                    : shape === 'earlyNegative'
                    ? leaf(2)
                    : right[i & 63],
        }));
        const expected = compareBatch('recursive', pairs).answers;
        const data = Object.fromEntries(
            modes.map((mode) => [mode, { samples: [] as number[], stats: compareBatch(mode, pairs).stats }])
        );
        for (const mode of modes) for (let i = 0; i < 4; i++) compareBatch(mode, pairs);
        for (let i = 0; i < 9; i++)
            for (const mode of shuffle(modes)) {
                const start = performance.now();
                const result = compareBatch(mode, pairs);
                const end = performance.now();
                if (!result.answers.every((v, j) => v === expected[j])) throw Error('parity');
                data[mode].samples.push(end - start);
            }
        results.push({
            depth,
            shape,
            comparisons: pairs.length,
            strategies: Object.fromEntries(
                modes.map((mode) => [
                    mode,
                    { ...data[mode], medianMs: [...data[mode].samples].sort((a, b) => a - b)[4] },
                ])
            ),
        });
    }
console.log(JSON.stringify({ node: '22.16.0', warmups: 4, trials: 9, results }, null, 2));
