/*
 * overloadCoverage.test.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 */

import assert from 'assert';

import { solveOverloadCoverage } from '../analyzer/overloadCoverage';

function compare(rows: number[][], width: number) {
    const winners = new Set<number>();
    let complete = true;
    for (let value = 0; value < 2 ** width; value++) {
        const winner = rows.findIndex((row) => row.every((mask, arg) => mask & (1 << ((value >> arg) & 1))));
        if (winner < 0) {
            complete = false;
        } else {
            winners.add(winner);
        }
    }
    const result = solveOverloadCoverage(rows, width, 16384);
    assert(result);
    assert.strictEqual(result.complete, complete);
    assert.deepStrictEqual(
        result.winners,
        [...winners].sort((a, b) => a - b)
    );
}

test('OverloadCoverageExhaustiveSmallTables', () => {
    const choices = Array.from({ length: 16 }, (_, i) => [i & 3, i >> 2]);
    for (const first of choices) {
        for (const second of choices) {
            for (const third of choices) {
                compare([first, second, third], 2);
            }
        }
    }
});

test('OverloadCoverageRandomTables', () => {
    let seed = 42;
    function random(n: number) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return Math.floor((seed / 2 ** 32) * n);
    }
    for (let i = 0; i < 1000; i++) {
        const width = random(9);
        compare(
            Array.from({ length: random(17) }, () => Array.from({ length: width }, () => random(4))),
            width
        );
    }
});

test('OverloadCoverageIrrelevantPrefixAndPriority', () => {
    const prefix = Array<number>(19).fill(3);
    const result = solveOverloadCoverage(
        [
            [...prefix, 1],
            [...prefix, 2],
            [...prefix, 3],
        ],
        20
    );
    assert(result);
    assert(result.complete);
    assert.deepStrictEqual(result.winners, [0, 1]);
    assert(result.states < 64);
});

test('OverloadCoverageBudgetAndEmptyDomain', () => {
    assert.strictEqual(solveOverloadCoverage([[1], [2]], 1, 1), undefined);
    assert.strictEqual(solveOverloadCoverage([[4]], 1), undefined);
    assert.strictEqual(solveOverloadCoverage([[1]], 2), undefined);
    compare([], 0);
    compare([[]], 0);
});
