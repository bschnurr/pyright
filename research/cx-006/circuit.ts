// Finite, acyclic, pure Boolean compatibility model. NOT a native Pyright adapter.
export type Expr =
    | { op: 'const'; value: boolean }
    | { op: 'atom'; id: number }
    | { op: 'and' | 'or'; children: readonly Expr[] };
type Node =
    | { op: 'const'; value: boolean }
    | { op: 'atom'; id: number }
    | { op: 'and' | 'or'; children: readonly number[] };
export interface Plan {
    nodes: readonly Node[];
    roots: readonly number[];
    atomCount: number;
    inputVisits: number;
}
export interface Stats {
    visits: number;
    atomReads: number;
    hits: number;
}
export const atom = (id: number): Expr => ({ op: 'atom', id });
export const gate = (op: 'and' | 'or', children: readonly Expr[]): Expr => ({ op, children });
export const constant = (value: boolean): Expr => ({ op: 'const', value });
class Decline extends Error {}
// Ordered structural interning, constant folding and idempotence. The work budget
// charges every visited occurrence (including cache hits), not only unique nodes.
export function compile(roots: readonly Expr[], atomCount: number, maxVisits = 200000): Plan | undefined {
    if (
        !Number.isSafeInteger(atomCount) ||
        atomCount < 0 ||
        atomCount > 1000000 ||
        !Number.isSafeInteger(maxVisits) ||
        maxVisits < 1 ||
        roots.length > maxVisits
    )
        return undefined;
    const nodes: Node[] = [],
        keys = new Map<string, number>();
    const seen = new WeakMap<Expr, number>(),
        pending = new WeakSet<Expr>();
    let inputVisits = 0;
    function intern(key: string, node: Node): number {
        const old = keys.get(key);
        if (old !== undefined) return old;
        const id = nodes.length;
        nodes.push(node);
        keys.set(key, id);
        return id;
    }
    const falsity = intern('F', { op: 'const', value: false });
    const truth = intern('T', { op: 'const', value: true });
    function lower(expr: Expr, depth: number): number {
        if (++inputVisits > maxVisits || depth > 128 || pending.has(expr)) throw new Decline();
        const old = seen.get(expr);
        if (old !== undefined) return old;
        pending.add(expr);
        let id: number;
        if (expr.op === 'const') id = expr.value ? truth : falsity;
        else if (expr.op === 'atom') {
            if (!Number.isSafeInteger(expr.id) || expr.id < 0 || expr.id >= atomCount) throw new Decline();
            id = intern('a:' + expr.id, { op: 'atom', id: expr.id });
        } else {
            const identity = expr.op === 'and' ? truth : falsity;
            const absorbing = expr.op === 'and' ? falsity : truth;
            const unique = new Set<number>();
            let absorbed = false;
            // Validate even absorbed branches; don't hide malformed or cyclic input.
            for (const child of expr.children) {
                const c = lower(child, depth + 1);
                if (c === absorbing) absorbed = true;
                else if (c !== identity) unique.add(c);
            }
            const children = [...unique];
            id = absorbed
                ? absorbing
                : children.length === 0
                ? identity
                : children.length === 1
                ? children[0]
                : intern(expr.op + ':' + children.join(','), { op: expr.op, children });
        }
        pending.delete(expr);
        seen.set(expr, id);
        return id;
    }
    try {
        return { nodes, roots: roots.map((r) => lower(r, 0)), atomCount, inputVisits };
    } catch (e) {
        if (e instanceof Decline) return undefined;
        throw e;
    }
}
// Each evaluation gets a new cache; values must be stable for the whole call.
// Atom IDs identify directed, context-qualified pure predicates, not raw type IDs.
export function evaluate(plan: Plan, read: (id: number) => boolean): { values: boolean[]; stats: Stats } {
    const memo = new Int8Array(plan.nodes.length);
    const stats: Stats = { visits: 0, atomReads: 0, hits: 0 };
    function visit(id: number): boolean {
        stats.visits++;
        if (memo[id]) {
            stats.hits++;
            return memo[id] === 1;
        }
        const n = plan.nodes[id];
        let value: boolean;
        if (n.op === 'const') value = n.value;
        else if (n.op === 'atom') {
            stats.atomReads++;
            value = read(n.id);
        } else value = n.op === 'and' ? n.children.every(visit) : n.children.some(visit);
        memo[id] = value ? 1 : -1;
        return value;
    }
    return { values: plan.roots.map(visit), stats };
}
// Stronger reference than naive repeated comparisons: memoize atoms only.
export function evaluateTree(
    roots: readonly Expr[],
    atomCount: number,
    read: (id: number) => boolean,
    cacheAtoms: boolean
) {
    const memo = cacheAtoms ? new Int8Array(atomCount) : undefined;
    const stats: Stats = { visits: 0, atomReads: 0, hits: 0 };
    function visit(n: Expr): boolean {
        stats.visits++;
        if (n.op === 'const') return n.value;
        if (n.op === 'atom') {
            if (memo?.[n.id]) {
                stats.hits++;
                return memo[n.id] === 1;
            }
            stats.atomReads++;
            const v = read(n.id);
            if (memo) memo[n.id] = v ? 1 : -1;
            return v;
        }
        return n.op === 'and' ? n.children.every(visit) : n.children.some(visit);
    }
    return { values: roots.map(visit), stats };
}

// Control: if producer already shares expression objects, memoize gates lazily
// by identity; no structural compilation or eager traversal is needed.
export function evaluateLazy(roots: readonly Expr[], atomCount: number, read: (id: number) => boolean) {
    const memo = new Int8Array(atomCount);
    const gates = new WeakMap<Expr, boolean>();
    const stats: Stats = { visits: 0, atomReads: 0, hits: 0 };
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
        const previous = gates.get(n);
        if (previous !== undefined) {
            stats.hits++;
            return previous;
        }
        const value = n.op === 'and' ? n.children.every(visit) : n.children.some(visit);
        gates.set(n, value);
        return value;
    }
    return { values: roots.map(visit), stats };
}
