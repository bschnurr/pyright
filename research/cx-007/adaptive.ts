import { Expr, Stats } from './circuit';

// Research model only: finite acyclic immutable expressions, valid IDs and a
// total, pure reader whose results are stable for this entire batch.
export interface AdaptiveOptions {
    minRoots: number;
    pilotRoots: number;
    maxObservations: number;
    minRepeats: number;
    minSavedVisits: number;
}
export const defaults: Readonly<AdaptiveOptions> = {
    minRoots: 256,
    pilotRoots: 16,
    maxObservations: 128,
    minRepeats: 3,
    minSavedVisits: 128,
};
export interface AdaptiveStats extends Stats {
    pilotRoots: number;
    observations: number;
    selectedGates: number;
    gateHits: number;
    estimatedSavedVisits: number;
}
interface Observation {
    count: number;
    savedVisits: number;
    value: boolean;
}
export function evaluateAdaptive(
    roots: readonly Expr[],
    atomCount: number,
    read: (id: number) => boolean,
    options: Readonly<AdaptiveOptions> = defaults
): { values: boolean[]; stats: AdaptiveStats } {
    const memo = new Int8Array(atomCount);
    const stats: AdaptiveStats = {
        visits: 0,
        atomReads: 0,
        hits: 0,
        pilotRoots: 0,
        observations: 0,
        selectedGates: 0,
        gateHits: 0,
        estimatedSavedVisits: 0,
    };
    function visit(n: Expr): boolean {
        stats.visits++;
        if (n.op === 'const') return n.value;
        if (n.op === 'atom') {
            if (memo[n.id]) {
                stats.hits++;
                return memo[n.id] === 1;
            }
            const v = read(n.id);
            stats.atomReads++;
            memo[n.id] = v ? 1 : -1;
            return v;
        }
        return n.op === 'and' ? n.children.every(visit) : n.children.some(visit);
    }
    if (roots.length < options.minRoots) return { values: roots.map(visit), stats };
    // Observe only actually reached immediate children of pilot roots. No
    // speculative evaluation or full-graph prepass. Atom memo remains live.
    const observed = new Map<Expr, Observation>();
    const values: boolean[] = [];
    function pilotChild(n: Expr): boolean {
        if ((n.op !== 'and' && n.op !== 'or') || stats.observations >= options.maxObservations) return visit(n);
        stats.observations++;
        const before = stats.visits;
        const value = visit(n);
        const cost = stats.visits - before - 1;
        const previous = observed.get(n);
        if (previous) {
            previous.count++;
            previous.savedVisits += cost;
        } else observed.set(n, { count: 1, savedVisits: 0, value });
        return value;
    }
    function root(n: Expr, child: (n: Expr) => boolean): boolean {
        if (n.op !== 'and' && n.op !== 'or') return visit(n);
        stats.visits++;
        return n.op === 'and' ? n.children.every(child) : n.children.some(child);
    }
    const pilot = Math.min(roots.length, options.pilotRoots);
    for (let i = 0; i < pilot; i++) {
        values.push(root(roots[i], pilotChild));
        stats.pilotRoots++;
    }
    const selected = new Map<Expr, boolean>();
    for (const [n, o] of observed) {
        if (o.count >= options.minRepeats && o.savedVisits >= options.minSavedVisits) {
            selected.set(n, o.value);
            stats.estimatedSavedVisits += o.savedVisits;
        }
    }
    stats.selectedGates = selected.size;
    if (!selected.size) {
        // No additional lookup in the recursive baseline after declining.
        for (let i = pilot; i < roots.length; i++) values.push(visit(roots[i]));
    } else {
        function selectedChild(n: Expr): boolean {
            const result = selected.get(n);
            if (result !== undefined) {
                stats.visits++;
                stats.hits++;
                stats.gateHits++;
                return result;
            }
            return visit(n);
        }
        for (let i = pilot; i < roots.length; i++) values.push(root(roots[i], selectedChild));
    }
    return { values, stats };
}
