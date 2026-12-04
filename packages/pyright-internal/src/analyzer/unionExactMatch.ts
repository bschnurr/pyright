/*
 * unionExactMatch.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 */

import { isClass, isTypeSame, maxTypeRecursionCount, Type, TypeFlags } from './types';
import { requiresSpecialization } from './typeUtils';

export interface ExactUnionMatchResult {
    readonly matched: boolean;
    readonly remainingDest: Type[];
}

// With default equality options, category and compatibility flags must match.
// Class names are necessary only before the top-level recursion cutoff.
// Do not encode nested arguments: recursive equality can approximate them.
function coarseKey(type: Type, recursionCount: number): string {
    const prefix = type.category + '/' + (type.flags & TypeFlags.TypeCompatibilityMask);
    return recursionCount <= maxTypeRecursionCount && isClass(type)
        ? prefix + '/' + type.shared.fullName
        : prefix;
}

// Consume the first matching source occurrence for each eligible destination.
// Preserve the caller's source array identity and the order of all residuals.
export function matchExactUnionSubtypes(
    source: Type[],
    destination: readonly Type[],
    recursionCount: number,
    useIndex: boolean
): ExactUnionMatchResult {
    const remainingDest: Type[] = [];
    let matched = false;
    const initialWidth = source.length;
    let failedChecks = 0;
    let attemptedIndex = !useIndex || initialWidth < 64 || destination.length < 64;
    let index: Map<string, number[]> | undefined;
    let consumed: Uint8Array | undefined;
    let cursors: Map<string, number> | undefined;
    let visits = 0;
    const visitBudget = 8 * (initialWidth + destination.length);

    function compact() {
        if (!consumed) {
            return;
        }
        let write = 0;
        for (let read = 0; read < source.length; read++) {
            if (!consumed[read]) {
                source[write++] = source[read];
            }
        }
        source.length = write;
        index = undefined;
        consumed = undefined;
        cursors = undefined;
    }

    for (const dest of destination) {
        if (requiresSpecialization(dest)) {
            remainingDest.push(dest);
            continue;
        }

        if (!attemptedIndex && failedChecks >= 4 * initialWidth) {
            attemptedIndex = true;
            // Decline cheap tails or unselective indexes. This is a heuristic,
            // never a certificate of type equality or incompatibility.
            if (source.length >= 64) {
                const sample = new Set<string>();
                for (let i = 0; i < Math.min(source.length, 32); i++) {
                    sample.add(coarseKey(source[Math.floor((i * source.length) / 32)], recursionCount));
                }
                if (sample.size >= 8) {
                    index = new Map();
                    consumed = new Uint8Array(source.length);
                    cursors = new Map();
                    source.forEach((type, i) => {
                        const key = coarseKey(type, recursionCount);
                        const bucket = index!.get(key);
                        if (bucket) {
                            bucket.push(i);
                        } else {
                            index!.set(key, [i]);
                        }
                    });
                }
            }
        }

        if (index && consumed && cursors) {
            const key = coarseKey(dest, recursionCount);
            const bucket = index.get(key) ?? [];
            let start = cursors.get(key) ?? 0;
            while (start < bucket.length && consumed[bucket[start]]) {
                start++;
                visits++;
            }
            cursors.set(key, start);
            let found = false;
            for (let i = start; i < bucket.length; i++) {
                if (++visits > visitBudget) {
                    // Resume the original scan for this same destination.
                    compact();
                    break;
                }
                const position = bucket[i];
                if (!consumed[position] && isTypeSame(source[position], dest, {}, recursionCount)) {
                    consumed[position] = 1;
                    matched = found = true;
                    break;
                }
            }
            if (index) {
                if (!found) {
                    remainingDest.push(dest);
                }
                continue;
            }
        }

        const position = source.findIndex((type) => isTypeSame(type, dest, {}, recursionCount));
        if (!attemptedIndex) {
            failedChecks += position < 0 ? source.length : position;
        }
        if (position >= 0) {
            source.splice(position, 1);
            matched = true;
        } else {
            remainingDest.push(dest);
        }
    }

    compact();
    return { matched, remainingDest };
}
