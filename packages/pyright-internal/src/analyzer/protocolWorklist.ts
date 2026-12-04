/*
 * protocolWorklist.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 *
 * Solves finite monotone compatibility obligation graphs.
 * This experimental helper is not wired into the type evaluator.
 */

export interface ProtocolObligation {
    readonly op: 'and' | 'or';
    readonly deps: readonly number[];
}

export interface ProtocolWorklistResult {
    readonly live: Uint8Array;
    readonly edges: number;
    readonly notifications: number;
    readonly failed: number;
}

// Compute the greatest fixed point, starting with all nodes true.
// Empty AND is true; empty OR is false. Cycles alone do not imply failure.
// Each node is enqueued at most once and each reverse edge is visited at most once.
export function solveProtocolObligations(graph: readonly ProtocolObligation[]): ProtocolWorklistResult {
    const reverse: number[][] = Array.from({ length: graph.length }, () => []);
    const remaining = new Uint32Array(graph.length);
    const live = new Uint8Array(graph.length).fill(1);
    const queue: number[] = [];
    let edges = 0;
    let notifications = 0;

    for (let i = 0; i < graph.length; i++) {
        const node = graph[i];
        remaining[i] = node.deps.length;
        for (const dep of node.deps) {
            if (!Number.isInteger(dep) || dep < 0 || dep >= graph.length) {
                throw new RangeError('Invalid protocol obligation edge');
            }
            reverse[dep].push(i);
            edges++;
        }

        if (node.op === 'or' && node.deps.length === 0) {
            live[i] = 0;
            queue.push(i);
        }
    }

    // Use an index rather than Array.shift(), which can move array entries.
    for (let head = 0; head < queue.length; head++) {
        for (const parent of reverse[queue[head]]) {
            notifications++;
            if (!live[parent]) {
                continue;
            }

            if (graph[parent].op === 'and' || --remaining[parent] === 0) {
                live[parent] = 0;
                queue.push(parent);
            }
        }
    }

    return { live, edges, notifications, failed: queue.length };
}
