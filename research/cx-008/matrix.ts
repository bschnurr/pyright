/* Standalone research model. Not native Pyright code. */
export type Relation = (source: number, destination: number) => boolean;
export interface Query {
    readonly source: readonly number[];
    // Sorted unique indices. Same array identity may be shared across queries.
    readonly destination: readonly number[];
}
export type Mode = 'scalar' | 'byte' | 'byteMask' | 'byteCanonical' | 'lazyPacked' | 'eagerPacked';
export interface Stats {
    calls: number;
    cellVisits: number;
    wordVisits: number;
    rows: number;
    bytes: number;
    maskBuilds: number;
    maskHits: number;
}
export interface Result {
    answers: boolean[];
    stats: Stats;
}
const maxCells = 16 * 1024 * 1024;

// Contract: all indices are validated at the boundary, domains are dense, relation
// is total, stable and pure for this operation, and query arrays are immutable.
// No value/row result survives the call. Empty source succeeds; empty dest fails
// for a nonempty source. A malformed or oversized input is declined.
export function solve(
    mode: Mode,
    n: number,
    m: number,
    queries: readonly Query[],
    relation: Relation
): Result | undefined {
    if (
        !Number.isSafeInteger(n) ||
        !Number.isSafeInteger(m) ||
        n < 0 ||
        m < 0 ||
        n > maxCells ||
        m > maxCells ||
        n * m > maxCells
    )
        return undefined;
    const validated = new Set<readonly number[]>();
    for (const q of queries) {
        for (const s of q.source) if (!Number.isInteger(s) || s < 0 || s >= n) return undefined;
        if (!validated.has(q.destination)) {
            let prev = -1;
            for (const d of q.destination) {
                if (!Number.isInteger(d) || d <= prev || d >= m) return undefined;
                prev = d;
            }
            validated.add(q.destination);
        }
    }
    const stats: Stats = { calls: 0, cellVisits: 0, wordVisits: 0, rows: 0, bytes: 0, maskBuilds: 0, maskHits: 0 };
    const invoke = (s: number, d: number) => {
        stats.calls++;
        return relation(s, d);
    };
    if (mode === 'scalar') {
        return {
            answers: queries.map((q) =>
                q.source.every((s) =>
                    q.destination.some((d) => {
                        stats.cellVisits++;
                        return invoke(s, d);
                    })
                )
            ),
            stats,
        };
    }
    if (mode === 'byte' || mode === 'byteMask' || mode === 'byteCanonical') {
        const rows = new Map<number, Uint8Array>();
        const check = (s: number, ds: readonly number[]) => {
            if (!ds.length) return false;
            let row = rows.get(s);
            if (!row) {
                row = new Uint8Array(m);
                rows.set(s, row);
                stats.rows++;
                stats.bytes += row.byteLength;
            }
            for (const d of ds) {
                stats.cellVisits++;
                let v = row[d];
                if (!v) {
                    v = invoke(s, d) ? 2 : 1;
                    row[d] = v;
                }
                if (v === 2) return true;
            }
            return false;
        };
        if (mode === 'byteMask' || mode === 'byteCanonical') {
            const maskAnswers = new Map<readonly number[] | string, Map<number, boolean>>();
            const keys = new Map<readonly number[], string>();
            return {
                answers: queries.map((q) => {
                    let key: readonly number[] | string = q.destination;
                    if (mode === 'byteCanonical') {
                        let encoded = keys.get(q.destination);
                        if (encoded === undefined) {
                            encoded = q.destination.join(',');
                            keys.set(q.destination, encoded);
                            stats.maskBuilds++;
                        }
                        key = encoded;
                    }
                    let bySource = maskAnswers.get(key);
                    if (!bySource) {
                        bySource = new Map();
                        maskAnswers.set(key, bySource);
                    }
                    return q.source.every((s) => {
                        const v = bySource!.get(s);
                        if (v !== undefined) {
                            stats.maskHits++;
                            return v;
                        }
                        const answer = check(s, q.destination);
                        bySource!.set(s, answer);
                        return answer;
                    });
                }),
                stats,
            };
        }
        return { answers: queries.map((q) => q.source.every((s) => check(s, q.destination))), stats };
    }
    const width = Math.ceil(m / 32);
    const packed = new Map<readonly number[], { word: number; mask: number }[]>();
    const getMask = (ds: readonly number[]) => {
        let result = packed.get(ds);
        if (result) return result;
        result = [];
        for (const d of ds) {
            const word = d >>> 5,
                bit = 1 << (d & 31);
            const last = result[result.length - 1];
            if (last && last.word === word) last.mask |= bit;
            else result.push({ word, mask: bit });
        }
        packed.set(ds, result);
        stats.maskBuilds++;
        return result;
    };
    if (mode === 'eagerPacked') {
        const bits = new Uint32Array(n * width);
        stats.rows = n;
        stats.bytes = bits.byteLength;
        for (let s = 0; s < n; s++)
            for (let d = 0; d < m; d++) {
                if (invoke(s, d)) bits[s * width + (d >>> 5)] |= 1 << (d & 31);
            }
        return {
            answers: queries.map((q) => {
                const words = getMask(q.destination);
                return q.source.every((s) =>
                    words.some(({ word, mask }) => {
                        stats.wordVisits++;
                        return (bits[s * width + word] & mask) !== 0;
                    })
                );
            }),
            stats,
        };
    }
    const rows = new Map<number, { known: Uint32Array; yes: Uint32Array }>();
    const check = (s: number, words: { word: number; mask: number }[]) => {
        if (!words.length) return false;
        let row = rows.get(s);
        if (!row) {
            row = { known: new Uint32Array(width), yes: new Uint32Array(width) };
            rows.set(s, row);
            stats.rows++;
            stats.bytes += row.known.byteLength + row.yes.byteLength;
        }
        // First seek an already-proven witness anywhere in the selected set.
        // This is legal only for pure Boolean queries, NOT ordered winner selection.
        for (const { word, mask } of words) {
            stats.wordVisits++;
            if (row.yes[word] & mask) return true;
        }
        // Evaluate only unknown cells until the first success; known false skipped.
        for (const { word, mask } of words) {
            stats.wordVisits++;
            let unknown = (mask & ~row.known[word]) >>> 0;
            while (unknown) {
                const low = unknown & -unknown;
                const bit = 31 - Math.clz32(low);
                const d = word * 32 + bit;
                stats.cellVisits++;
                const yes = invoke(s, d);
                row.known[word] |= low;
                if (yes) {
                    row.yes[word] |= low;
                    return true;
                }
                unknown = (unknown & (unknown - 1)) >>> 0;
            }
        }
        return false;
    };
    return {
        answers: queries.map((q) => {
            const words = getMask(q.destination);
            return q.source.every((s) => check(s, words));
        }),
        stats,
    };
}
