/*
 * protocolWorklistCensus.test.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 */

import assert from 'assert';

import { withProtocolWorklistCensus } from '../analyzer/protocols';
import * as TestUtils from './testUtils';

test('ProtocolWorklistCensusPreservesDiagnostics', () => {
    const analyze = () => TestUtils.typeAnalyzeSampleFiles(['protocolWorklist1.py']);
    const baseline = analyze();
    const { result, census } = withProtocolWorklistCensus(analyze);

    TestUtils.validateResults(baseline, 1);
    TestUtils.validateResults(result, 1);

    const diagnostics = (files: TestUtils.FileAnalysisResult[]) =>
        files.map((file) =>
            [
                file.errors,
                file.warnings,
                file.infos,
                file.unusedCodes,
                file.unreachableCodes,
                file.deprecateds,
            ].map((items) => items.map((diag) => diag.toJsonObj()))
        );

    assert.deepStrictEqual(diagnostics(result), diagnostics(baseline));
    assert(census.calls > 0);
    assert(census.recursiveAssumptionHits > 0);
    assert(census.bodyChecks > 0);
    assert(census.maxPendingDepth > 0);
    assert.strictEqual(
        census.calls,
        census.recursiveAssumptionHits +
            census.universalPendingReturns +
            census.universalProofReturns +
            census.positiveCacheReturns +
            census.negativeCacheReturns +
            census.bodyChecks
    );
    assert(census.repeatedBodyIdentityPairs <= census.bodyChecks);
    assert(census.negativeCacheRechecks <= census.bodyChecks);
    assert(census.universalProofLimitHits <= census.universalProofAttempts);
});

test('ProtocolWorklistCensusRestoresSessionAfterException', () => {
    const { census } = withProtocolWorklistCensus(() => {
        assert.throws(() =>
            withProtocolWorklistCensus(() => {
                throw new Error('intentional failure');
            })
        );
        TestUtils.typeAnalyzeSampleFiles(['protocolWorklist1.py']);
    });
    assert(census.calls > 0);
});
