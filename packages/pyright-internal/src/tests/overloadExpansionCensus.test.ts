/*
 * overloadExpansionCensus.test.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 */

import assert from 'assert';

import { withOverloadExpansionCensus } from '../analyzer/typeEvaluator';
import * as TestUtils from './testUtils';

test('OverloadExpansionCensusPreservesDiagnostics', () => {
    const analyze = () => TestUtils.typeAnalyzeSampleFiles(['overloadCoverage1.py']);
    const baseline = analyze();
    const { result, census } = withOverloadExpansionCensus(analyze);
    TestUtils.validateResults(baseline, 0);
    TestUtils.validateResults(result, 0);

    const diagnostics = (files: TestUtils.FileAnalysisResult[]) =>
        files.map((file) =>
            [file.errors, file.warnings, file.infos, file.unusedCodes, file.unreachableCodes, file.deprecateds].map(
                (items) => items.map((diag) => diag.toJsonObj())
            )
        );

    assert.deepStrictEqual(diagnostics(result), diagnostics(baseline));
    assert(census.expansionAttempts > 0);
    assert(census.expandedValidations > 0);
    assert(census.maxCombinations > 1);
    assert(census.combinationsVisited <= census.combinationsOffered);
    assert(census.failedValidations <= census.speculativeValidations);
    assert(census.incompleteValidations <= census.speculativeValidations);
    assert(census.expandedValidations <= census.speculativeValidations);
});
