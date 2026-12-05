/* Standalone research: immutable, finite nominal type snapshots, not native Pyright types. */
export interface Shape {
    readonly declaration: number;
    readonly instance: boolean;
    readonly args: readonly Shape[];
}
export interface Comparison {
    readonly left: Shape;
    readonly right: Shape;
}
export type Mode = 'recursive' | 'pairMemo' | 'intern';
export interface Stats {
    visits: number;
    hits: number;
    interned: number;
    declined: number;
}

// A full structural comparison for the model (no native recursion approximation).
export function exact(a: Shape, b: Shape, stats: Stats): boolean {
    stats.visits++;
    return (
        a === b ||
        (a.declaration === b.declaration &&
            a.instance === b.instance &&
            a.args.length === b.args.length &&
            a.args.every((child, i) => exact(child, b.args[i], stats)))
    );
}

// Scoped to one immutable snapshot. Full tuple encoding is collision-free for
// validated integer declarations, flags and child IDs. No global type IDs.
export function createInterner(stats: Stats, maxVisits = 200000) {
    const ids = new WeakMap<Shape, number>();
    const pending = new WeakSet<Shape>();
    const table = new Map<string, number>();
    let exhausted = false;
    function intern(node: Shape, depth = 0): number | undefined {
        if (exhausted || ++stats.visits > maxVisits) {
            exhausted = true;
            return undefined;
        }
        if (depth > 64 || pending.has(node)) return undefined;
        const cached = ids.get(node);
        if (cached !== undefined) {
            stats.hits++;
            return cached;
        }
        if (!Number.isSafeInteger(node.declaration) || node.declaration < 0 || typeof node.instance !== 'boolean')
            return undefined;
        pending.add(node);
        const children: number[] = [];
        try {
            for (const arg of node.args) {
                const id = intern(arg, depth + 1);
                if (id === undefined) return undefined;
                children.push(id);
            }
            const key = JSON.stringify([node.declaration, node.instance, children]);
            let id = table.get(key);
            if (id === undefined) {
                id = table.size;
                table.set(key, id);
                stats.interned++;
            }
            ids.set(node, id);
            return id;
        } finally {
            pending.delete(node);
        }
    }
    return { intern };
}

// Caller promises finite acyclic snapshots even when interning declines.
// Decline is not a negative answer: use the exact baseline in that case.
export function compareBatch(mode: Mode, pairs: readonly Comparison[], budget = 200000) {
    const stats: Stats = { visits: 0, hits: 0, interned: 0, declined: 0 };
    if (mode === 'recursive') return { answers: pairs.map((p) => exact(p.left, p.right, stats)), stats };
    if (mode === 'pairMemo') {
        const memo = new WeakMap<Shape, WeakMap<Shape, boolean>>();
        function compare(a: Shape, b: Shape): boolean {
            stats.visits++;
            if (a === b) return true;
            let row = memo.get(a);
            const cached = row?.get(b);
            if (cached !== undefined) {
                stats.hits++;
                return cached;
            }
            const value =
                a.declaration === b.declaration &&
                a.instance === b.instance &&
                a.args.length === b.args.length &&
                a.args.every((child, i) => compare(child, b.args[i]));
            if (!row) {
                row = new WeakMap();
                memo.set(a, row);
            }
            row.set(b, value);
            return value;
        }
        return { answers: pairs.map((p) => compare(p.left, p.right)), stats };
    }
    const interner = createInterner(stats, budget);
    return {
        answers: pairs.map(({ left, right }) => {
            // Cheap negatives and identity checks precede any interning work.
            if (left === right) return true;
            if (
                left.declaration !== right.declaration ||
                left.instance !== right.instance ||
                left.args.length !== right.args.length
            )
                return false;
            const a = interner.intern(left),
                b = interner.intern(right);
            if (a === undefined || b === undefined) {
                stats.declined++;
                return exact(left, right, stats);
            }
            return a === b;
        }),
        stats,
    };
}
