'use strict';
// CX-015: deterministic scheduling model. No native Pyright objects.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const modes = ['directory', 'signature', 'weighted', 'replicate', 'quota'];
const sum = a => a.reduce((s, x) => s + x, 0);
const range = n => Array.from({ length: n }, (_, i) => i);
const rng = seed => n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
function plan(c, w, mode, extra = w) {
    const groups = new Map();
    for (const r of c.roots) { if (!groups.has(r.hint)) groups.set(r.hint, []); groups.get(r.hint).push(r); }
    const entries = [...groups].sort((a, b) => a[0] - b[0]);
    function pack(counts) {
        const chunks = [];
        entries.forEach(([lib, rs], i) => {
            const bins = range(counts[i]).map(() => ({ lib, roots: [], cost: 0 }));
            for (const r of [...rs].sort((a, b) => b.estimate - a.estimate || a.id - b.id)) {
                const b = bins.reduce((a, b) => a.cost <= b.cost ? a : b);
                b.roots.push(r); b.cost += r.estimate;
            }
            chunks.push(...bins);
        });
        const queues = range(w).map(() => []), keys = range(w).map(() => new Set()), loads = range(w).map(() => 0);
        chunks.sort((a, b) => b.cost + c.estimates[b.lib] - a.cost - c.estimates[a.lib] || a.lib - b.lib);
        for (const ch of chunks) {
            const score = i => loads[i] + ch.cost + (keys[i].has(ch.lib) ? 0 : c.estimates[ch.lib]);
            const i = range(w).reduce((a, b) => score(a) <= score(b) ? a : b);
            loads[i] = score(i); keys[i].add(ch.lib); queues[i].push(...ch.roots);
        }
        return { queues, predicted: Math.max(...loads), predictedWork: sum(loads), copies: sum(keys.map(k => k.size)) };
    }
    if (mode === 'weighted' || mode === 'replicate' || mode === 'quota') {
        const counts = entries.map(() => 1);
        let best = pack(counts), trials = 0;
        // One additional chunk is at most one additional hinted library copy.
        // Bound planning work; budget is extra chunks, not measured RSS.
        if (mode === 'replicate' && c.roots.length <= 2048 && entries.length <= 64 && w <= 16) {
            for (let step = 0; step < extra; step++) {
                let chosen = -1, candidate = best;
                for (let i = 0; i < entries.length; i++) {
                    if (counts[i] >= Math.min(w, entries[i][1].length)) continue;
                    const next = counts.slice(); next[i]++;
                    const p = pack(next); trials++;
                    // Require >=1% predicted makespan saving. Never optimize solely for copies.
                    if (p.predicted < best.predicted * .99 && (p.predicted < candidate.predicted ||
                        (p.predicted === candidate.predicted && p.predictedWork < candidate.predictedWork))) { candidate = p; chosen = i; }
                }
                if (chosen < 0) break;
                counts[chosen]++; best = candidate;
            }
        }
        // Cheap alternative: assign extra slots to the most expensive remaining
        // group, using a relaxed continuous lower bound, then pack only once.
        if (mode === 'quota' && c.roots.length <= 2048 && entries.length <= 64 && w <= 16) {
            const work = entries.map(([, rs]) => sum(rs.map(r => r.estimate)));
            const lower = (sum(work) + sum(entries.map(([lib]) => c.estimates[lib]))) / w;
            const next = counts.slice();
            for (let step = 0; step < extra; step++) {
                let chosen = -1, max = lower;
                for (let i = 0; i < entries.length; i++) {
                    if (next[i] >= Math.min(w, entries[i][1].length)) continue;
                    const bound = c.estimates[entries[i][0]] + work[i] / next[i];
                    if (bound > max && work[i] > 0) { chosen = i; max = bound; }
                }
                if (chosen < 0) break;
                next[chosen]++;
            }
            const p = pack(next); trials++;
            if (p.predicted < best.predicted * .99) { best = p; counts.splice(0, counts.length, ...next); }
        }
        return { ...best, counts, trials };
    }
    const roots = mode === 'signature' ? entries.flatMap(([, rs]) => rs) : c.roots;
    const queues = range(w).map(() => []);
    roots.forEach((r, i) => queues[Math.floor(i * w / roots.length)].push(r));
    return { queues, trials: 0 };
}
function evaluate(c, queues, steal = false) {
    const w = queues.length, pending = queues.map(q => q.slice()), times = range(w).map(() => 0);
    const resident = range(w).map(() => new Set()), out = [];
    while (pending.some(q => q.length)) {
        const eligible = range(w).filter(i => steal || pending[i].length);
        const i = eligible.reduce((a, b) => times[a] <= times[b] ? a : b);
        const donor = range(w).map(j => (i + j) % w).find(j => pending[j].length);
        const r = pending[steal ? donor : i].shift();
        times[i] += r.cost;
        for (const d of r.deps) if (!resident[i].has(d)) { resident[i].add(d); times[i] += c.costs[d]; }
        out.push(r.id);
    }
    assert.deepEqual(out.sort((a, b) => a - b), range(c.roots.length));
    return { makespan: Math.max(...times), work: sum(times), copies: sum(resident.map(k => k.size)) };
}
function make(name, demand, costs, opts = {}) {
    const random = rng(opts.seed ?? 23), roots = [];
    demand.forEach((n, lib) => { for (let j = 0; j < n; j++) {
        const deps = [lib]; if (opts.mixed && costs.length > 1 && j % 3 === 0) deps.push((lib + 1) % costs.length);
        const cost = (opts.root ?? 10000) * (opts.skew && j % 7 === 0 ? 12 : 1);
        roots.push({ id: roots.length, hint: opts.wrong && j % 3 === 0 ? random(costs.length) : lib, estimate: opts.flat ? opts.root ?? 10000 : cost, cost, deps });
    }});
    if (opts.shuffle) for (let i = roots.length - 1; i > 0; i--) { const j = random(i + 1); [roots[i], roots[j]] = [roots[j], roots[i]]; }
    roots.forEach((r, i) => r.id = i);
    return { name, roots, costs, estimates: opts.flat ? costs.map(() => costs[0]) : costs.slice() };
}
const cases = [
    make('dominant', [96, 12, 12, 8], [180000, 180000, 180000, 180000], { shuffle: true, root: 25000 }),
    make('cold-dominant', [96, 12, 12, 8], [1800000, 180000, 180000, 180000], { shuffle: true, root: 5000 }),
    make('balanced', [32, 32, 32, 32], [180000, 180000, 180000, 180000], { root: 25000 }),
    make('balanced-shuffled', [32, 32, 32, 32], [180000, 180000, 180000, 180000], { shuffle: true, root: 25000 }),
    make('one-library', [128], [180000], { root: 25000 }),
    make('many-libraries', range(24).map(() => 5), range(24).map(i => 80000 + i * 12000), { shuffle: true }),
    make('skew', [64, 32, 20, 12], [180000, 80000, 500000, 10000], { shuffle: true, skew: true, root: 10000 }),
    make('mixed-wrong', [96, 12, 12, 8], [180000, 180000, 180000, 180000], { shuffle: true, root: 25000, mixed: true, wrong: true, flat: true }),
    make('cheap', [96, 12, 12, 8], [5, 5, 5, 5], { shuffle: true, root: 5 }),
];
function test() {
    const random = rng(4817); let plans = 0, roots = 0;
    for (let t = 0; t < 600; t++) {
        const n = 1 + random(8), c = make('random', range(n).map(() => random(12)), range(n).map(() => random(100)), { root: random(50), shuffle: true, mixed: t % 2, wrong: t % 3 === 0, skew: t % 5 === 0, flat: t % 7 === 0, seed: t });
        for (const w of [1, 2, 4, 8]) for (const mode of modes) {
            const p = plan(c, w, mode, 2), r = evaluate(c, p.queues, mode === 'directory');
            assert.ok(r.work >= r.makespan && r.makespan >= 0);
            if (mode === 'replicate' || mode === 'quota') { const base = plan(c, w, 'weighted'); assert.ok(p.predicted <= base.predicted); assert.ok(sum(p.counts) <= base.counts.length + 2); assert.ok(p.copies <= sum(p.counts)); }
            roots += c.roots.length; plans++;
        }
    }
    console.log(JSON.stringify({ cases: 600, plans, rootDispatchChecks: roots }));
}
function compute(seed, cost) { let v = seed | 0; for (let i = 0; i < cost; i++) v = (Math.imul(v ^ i, 1664525) + 1013904223) | 0; return v; }
function runRoots(rs, costs) { const cache = new Map(); return rs.map(r => [r.id, compute(r.deps.reduce((s, d) => { if (!cache.has(d)) cache.set(d, compute(d, costs[d])); return (s + cache.get(d)) | 0; }, r.id), r.cost)]); }
async function bench() {
    const pool = range(4).map(() => new Worker(__filename));
    const results = [], random = rng(17);
    const batch = async (c, mode, budget) => {
        const start = performance.now(), p = plan(c, 4, mode, budget), planned = performance.now();
        const parts = await Promise.all(pool.map((w, i) => new Promise((resolve, reject) => {
            const done = (err, value) => { clearTimeout(timer); w.off('message', msg); w.off('error', errfn); w.off('exit', exit); err ? reject(err) : resolve(value); };
            const msg = v => done(null, v), errfn = e => done(e), exit = code => done(Error('exit '+code));
            const timer = setTimeout(() => done(Error('timeout')), 30000);
            w.once('message', msg); w.once('error', errfn); w.once('exit', exit); w.postMessage({ roots: p.queues[i], costs: c.costs });
        })));
        return { ms: performance.now() - start, planMs: planned - start, values: parts.flat().sort((a, b) => a[0] - b[0]) };
    };
    try {
        for (const c of cases) {
            const expected = runRoots(c.roots, c.costs), records = {};
            const policies = [...modes.map(m => [m, m, 4]), ['replicate-1', 'replicate', 1]];
            for (const [name, mode, budget] of policies) {
                const p = plan(c, 4, mode, budget); records[name] = { ...evaluate(c, p.queues), trials: p.trials, counts: p.counts, samples: [], planSamples: [] };
                for (let i = 0; i < 2; i++) assert.deepEqual((await batch(c, mode, budget)).values, expected);
            }
            for (let t = 0; t < 7; t++) {
                const order = policies.slice(); for (let i = order.length - 1; i > 0; i--) { const j = random(i+1); [order[i], order[j]] = [order[j], order[i]]; }
                for (const [name, mode, budget] of order) { const r = await batch(c, mode, budget); assert.deepEqual(r.values, expected); records[name].samples.push(r.ms); records[name].planSamples.push(r.planMs); }
            }
            for (const r of Object.values(records)) { r.medianMs = r.samples.slice().sort((a,b)=>a-b)[3]; r.planMedianMs = r.planSamples.slice().sort((a,b)=>a-b)[3]; }
            results.push({ name: c.name, circularSimulation: evaluate(c, plan(c, 4, 'directory').queues, true), records });
        }
        console.log(JSON.stringify({ node: process.version, workers: 4, results }, null, 2));
    } finally { await Promise.all(pool.map(w => w.terminate())); }
}
if (!isMainThread) parentPort.on('message', ({ roots, costs }) => parentPort.postMessage(runRoots(roots, costs)));
else if (process.argv[2] === 'test') test();
else bench().catch(e => { console.error(e); process.exitCode = 1; });
