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
export function evaluateAdaptiveEpochs(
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
    const values: boolean[] = [];
    const observed = new Map<Expr, Observation>();
    let epochObservations = 0;
    function pilotChild(n: Expr): boolean {
        if ((n.op !== 'and' && n.op !== 'or') || epochObservations >= options.maxObservations) return visit(n);
        stats.observations++;
        epochObservations++;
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
    // Reconsider at bounded epochs so a prefix is not a permanent decision.
    // Cheap epochs suppress the next pilot; the uninstrumented tail's total
    // visits are already counted, so a later expensive epoch re-arms it.
    const epochSize = 256;
    let shouldProbe = true;
    for (let start = 0; start < roots.length; start += epochSize) {
        const end = Math.min(roots.length, start + epochSize);
        const before = stats.visits;
        const selected = new Map<Expr, boolean>();
        let next = start;
        if (shouldProbe && end - start >= options.pilotRoots * 2) {
            observed.clear();
            epochObservations = 0;
            const pilotEnd = Math.min(end, start + options.pilotRoots);
            for (; next < pilotEnd; next++) {
                values.push(root(roots[next], pilotChild));
                stats.pilotRoots++;
            }
            for (const [n, o] of observed) {
                if (o.count >= options.minRepeats && o.savedVisits >= options.minSavedVisits) {
                    selected.set(n, o.value);
                    stats.estimatedSavedVisits += o.savedVisits;
                }
            }
            stats.selectedGates += selected.size;
        }
        if (!selected.size) {
            for (; next < end; next++) values.push(visit(roots[next]));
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
            for (; next < end; next++) values.push(root(roots[next], selectedChild));
        }
        shouldProbe = selected.size > 0 || stats.visits - before >= 8 * (end - start);
    }
    return { values, stats };
}
