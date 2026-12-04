/*
 * protocolWorklist.test.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 */

import assert from 'assert';

import { ProtocolObligation, solveProtocolObligations } from '../analyzer/protocolWorklist';

function solve(graph: readonly ProtocolObligation[]) {
    return Array.from(solveProtocolObligations(graph).live, Boolean);
}

// Independent oracle: enumerate all fixed points and take their union.
// For a monotone Boolean graph, this is its greatest fixed point.
function exhaustiveOracle(graph: readonly ProtocolObligation[]): boolean[] {
    const greatest = graph.map(() => false);
    for (let mask = 0; mask < 2 ** graph.length; mask++) {
        const values = graph.map((_, i) => !!(mask & (1 << i)));
        const fixed = graph.every((node, i) => {
            const value = node.op === 'and' ? node.deps.every((d) => values[d]) : node.deps.some((d) => values[d]);
            return value === values[i];
        });
        if (fixed) {
            values.forEach((value, i) => {
                greatest[i] ||= value;
            });
        }
    }
    return greatest;
}

test('ProtocolWorklistEmptyGraph', () => {
    assert.deepStrictEqual(solve([]), []);
});

test('ProtocolWorklistConstants', () => {
    assert.deepStrictEqual(
        solve([
            { op: 'and', deps: [] },
            { op: 'or', deps: [] },
        ]),
        [true, false]
    );
});

test('ProtocolWorklistValidCycle', () => {
    assert.deepStrictEqual(
        solve([
            { op: 'and', deps: [1] },
            { op: 'and', deps: [0] },
        ]),
        [true, true]
    );
});

test('ProtocolWorklistFailurePropagatesThroughCycle', () => {
    const graph: ProtocolObligation[] = [
        { op: 'and', deps: [1, 2] },
        { op: 'and', deps: [0] },
        { op: 'or', deps: [] },
    ];
    assert.deepStrictEqual(solve(graph), [false, false, false]);
});

test('ProtocolWorklistIndependentAlternativeWithinCycle', () => {
    const graph: ProtocolObligation[] = [
        { op: 'and', deps: [1, 2] },
        { op: 'or', deps: [0, 3] },
        { op: 'or', deps: [] },
        { op: 'and', deps: [] },
    ];
    assert.deepStrictEqual(solve(graph), [false, true, false, true]);
});

test('ProtocolWorklistDuplicateEdges', () => {
    const graph: ProtocolObligation[] = [
        { op: 'or', deps: [1, 1] },
        { op: 'or', deps: [] },
    ];
    const result = solveProtocolObligations(graph);
    assert.deepStrictEqual(Array.from(result.live), [0, 0]);
    assert.strictEqual(result.edges, 2);
    assert.strictEqual(result.notifications, 2);
    assert.strictEqual(result.failed, 2);
});

test('ProtocolWorklistInvalidEdges', () => {
    for (const invalid of [-1, 1, 0.5, NaN]) {
        assert.throws(() => solve([{ op: 'and', deps: [invalid] }]), RangeError);
    }
});

test('ProtocolWorklistDeepCycleIsIterative', () => {
    const size = 10000;
    const graph: ProtocolObligation[] = Array.from({ length: size }, (_, i) => ({
        op: 'and',
        deps: [(i + 1) % size],
    }));
    graph.push({ op: 'or', deps: [] });
    graph[size - 1] = { op: 'and', deps: [0, size] };
    const result = solveProtocolObligations(graph);
    assert.strictEqual(result.failed, size + 1);
    assert.strictEqual(result.notifications, size + 1);
    assert.strictEqual(result.edges, size + 1);
});

test('ProtocolWorklistExhaustiveSmallGraphs', () => {
    let checked = 0;
    for (let n = 1; n <= 3; n++) {
        const choices: ProtocolObligation[] = [];
        for (const op of ['and', 'or'] as const) {
            for (let mask = 0; mask < 2 ** n; mask++) {
                const deps = Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i));
                choices.push({ op, deps });
            }
        }

        for (let code = 0; code < choices.length ** n; code++) {
            const graph: ProtocolObligation[] = [];
            let x = code;
            for (let i = 0; i < n; i++) {
                graph.push(choices[x % choices.length]);
                x = Math.floor(x / choices.length);
            }
            assert.deepStrictEqual(solve(graph), exhaustiveOracle(graph));
            checked++;
        }
    }
    assert.strictEqual(checked, 4164);
});

test('ProtocolWorklistRandomizedGraphs', () => {
    let seed = 20261204;
    const random = (n: number) => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return Math.floor((seed / 2 ** 32) * n);
    };

    for (let i = 0; i < 3000; i++) {
        const n = 1 + random(64);
        const graph: ProtocolObligation[] = Array.from({ length: n }, () => ({
            op: random(2) ? 'and' : 'or',
            deps: Array.from({ length: random(7) }, () => random(n)),
        }));
        let values = graph.map(() => true);
        while (true) {
            const next = graph.map((node) =>
                node.op === 'and' ? node.deps.every((d) => values[d]) : node.deps.some((d) => values[d])
            );
            if (next.every((value, j) => value === values[j])) {
                break;
            }
            values = next;
        }
        const result = solveProtocolObligations(graph);
        assert.deepStrictEqual(Array.from(result.live, Boolean), values);
        assert(result.notifications <= result.edges);
    }
});
