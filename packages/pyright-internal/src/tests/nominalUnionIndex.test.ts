/*
 * nominalUnionIndex.test.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 */

import assert from 'assert';

import {
    ClassType,
    ClassTypeFlags,
    combineTypes,
    isTypeSame,
    isUnion,
    Type,
    withNominalUnionIndex,
} from '../analyzer/types';
import { Uri } from '../common/uri/uri';
import * as TestUtils from './testUtils';

function nominal(name: string, id: number, flags = ClassTypeFlags.None) {
    return ClassType.cloneAsInstance(
        ClassType.createInstantiable(name, 'sample.' + name, 'sample', Uri.empty(), flags, id, undefined, undefined)
    );
}

function compare(input: Type[], maxSubtypeCount?: number) {
    const options = { maxSubtypeCount };
    const baseline = combineTypes([...input], options);
    const indexed = withNominalUnionIndex(() => combineTypes([...input], options));
    assert(isTypeSame(baseline, indexed, { honorTypeForm: true }));
    if (isUnion(baseline) && isUnion(indexed)) {
        assert.deepStrictEqual(indexed.priv.subtypes, baseline.priv.subtypes);
        baseline.priv.subtypes.forEach((type, i) => assert.strictEqual(indexed.priv.subtypes[i], type));
    }
}

test('NominalUnionIndexWideDistinctAndDuplicateClasses', () => {
    const classes = Array.from({ length: 128 }, (_, i) => nominal('C' + i, i));
    compare(classes);
    compare([...classes, ...classes.slice().reverse()]);
    compare(Array.from({ length: 128 }, (_, i) => nominal('C' + (i % 8), i % 8)));
});

test('NominalUnionIndexSameNameDifferentDeclarations', () => {
    compare(Array.from({ length: 128 }, (_, i) => nominal('Same', i)));
});

test('NominalUnionIndexCapAndFallback', () => {
    const classes = Array.from({ length: 128 }, (_, i) => nominal('C' + i, i));
    compare(classes, 64);
    compare([...classes, nominal('int', 129, ClassTypeFlags.BuiltIn)]);
    compare(classes.slice(0, 8));
});

test('NominalUnionIndexNestedScopesAndException', () => {
    const classes = Array.from({ length: 128 }, (_, i) => nominal('C' + i, i));
    assert.throws(() =>
        withNominalUnionIndex(() => {
            withNominalUnionIndex(() => compare(classes));
            throw new Error('intentional');
        })
    );
    compare(classes);
});

test('NominalUnionIndexNativeDiagnosticParity', () => {
    const analyze = () => TestUtils.typeAnalyzeSampleFiles(['nominalUnionIndex1.py']);
    const baseline = analyze();
    const candidate = withNominalUnionIndex(analyze);
    TestUtils.validateResults(baseline, 1);
    TestUtils.validateResults(candidate, 1);

    const diagnostics = (files: TestUtils.FileAnalysisResult[]) =>
        files.map((file) =>
            [file.errors, file.warnings, file.infos, file.unusedCodes, file.unreachableCodes, file.deprecateds].map(
                (items) => items.map((diag) => diag.toJsonObj())
            )
        );

    assert.deepStrictEqual(diagnostics(candidate), diagnostics(baseline));
});
