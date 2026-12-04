/*
 * overloadCoverage.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 *
 * Experimental model only: each overload accepts an independent subset of
 * each binary argument domain. Does not implement native overload inference.
 */

export interface OverloadCoverageResult {
    readonly complete: boolean;
    readonly winners: readonly number[];
    readonly states: number;
}

// BigInt literals require ES2020; Jest transpiles to ES2019.
const bigZero = BigInt(0);
const bigOne = BigInt(1);

interface StateResult {
    complete: boolean;
    winners: Set<number>;
}

// Each row is an overload in priority order. Masks 1, 2 and 3 represent
// the first, second and both domain elements. Zero accepts neither.
// Undefined means the proof budget was exhausted, not incompatibility.
export function solveOverloadCoverage(
    rows: readonly (readonly number[])[],
    width: number,
    maxStates = 4096
): OverloadCoverageResult | undefined {
    if (
        !Number.isInteger(width) ||
        width < 0 ||
        width > 64 ||
        rows.length > 4096 ||
        !Number.isInteger(maxStates) ||
        maxStates < 1 ||
        rows.some((row) => row.length !== width || row.some((mask) => !Number.isInteger(mask) || mask < 0 || mask > 3))
    ) {
        return undefined;
    }

    const bits = rows.map((_, i) => bigOne << BigInt(i));
    const masks = Array.from({ length: width }, (_, arg) => {
        let zero = bigZero;
        let one = bigZero;
        rows.forEach((row, i) => {
            if (row[arg] & 1) {
                zero |= bits[i];
            }
            if (row[arg] & 2) {
                one |= bits[i];
            }
        });
        return [zero, one];
    });
    const suffixUniversal = Array<bigint>(width + 1).fill(bigZero);
    const all = (bigOne << BigInt(rows.length)) - bigOne;
    suffixUniversal[width] = all;
    for (let arg = width - 1; arg >= 0; arg--) {
        suffixUniversal[arg] = suffixUniversal[arg + 1] & masks[arg][0] & masks[arg][1];
    }

    const memo = Array.from({ length: width + 1 }, () => new Map<bigint, StateResult>());
    const bitToIndex = new Map(bits.map((bit, i) => [bit, i]));
    let states = 0;

    function visit(arg: number, candidates: bigint): StateResult | undefined {
        const cached = memo[arg].get(candidates);
        if (cached) {
            return cached;
        }
        if (states >= maxStates) {
            return undefined;
        }
        states++;
        let result: StateResult;
        if (candidates === bigZero) {
            result = { complete: false, winners: new Set() };
        } else {
            const first = candidates & -candidates;
            if ((suffixUniversal[arg] & first) !== bigZero) {
                result = { complete: true, winners: new Set([bitToIndex.get(first)!]) };
            } else {
                const left = visit(arg + 1, candidates & masks[arg][0]);
                if (!left) {
                    return undefined;
                }
                const right = visit(arg + 1, candidates & masks[arg][1]);
                if (!right) {
                    return undefined;
                }
                result = {
                    complete: left.complete && right.complete,
                    winners: new Set([...left.winners, ...right.winners]),
                };
            }
        }
        memo[arg].set(candidates, result);
        return result;
    }

    const result = visit(0, all);
    return result && { complete: result.complete, winners: [...result.winners].sort((a, b) => a - b), states };
}
