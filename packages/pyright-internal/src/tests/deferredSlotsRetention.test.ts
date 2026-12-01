/// <reference lib="es2021.weakref" />

/*
 * deferredSlotsRetention.test.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 */

import assert from 'assert';
import { readFileSync } from 'fs';

import { ImportResolver } from '../analyzer/importResolver';
import { Program } from '../analyzer/program';
import { ConfigOptions } from '../common/configOptions';
import { NullConsole } from '../common/console';
import { FullAccessHost } from '../common/fullAccessHost';
import { pythonVersion3_12 } from '../common/pythonVersion';
import { RealTempFile, createFromRealFileSystem } from '../common/realFileSystem';
import { createServiceProvider } from '../common/serviceProviderExtensions';
import { UriEx } from '../common/uri/uriUtils';
import { resolveSampleFilePath } from './testUtils';

// Keep creation/disposal in a returned synchronous frame. An async frame or a
// matcher inspecting the live Program can itself keep the tested graph alive.
function createDisposedProgram() {
    const temp = new RealTempFile();
    const service = createServiceProvider(createFromRealFileSystem(temp), new NullConsole(), temp);
    const uri = UriEx.file(resolveSampleFilePath('deferredSlotsRetention.py'));
    const config = new ConfigOptions(uri.getDirectory());
    config.defaultPythonVersion = pythonVersion3_12;
    config.initializeTypeCheckingMode('basic');
    const resolver = new ImportResolver(service, config, new FullAccessHost(service));
    const program = new Program(resolver, config, service);
    try {
        program.setTrackedFiles([uri]);
        program.setFileOpened(uri, 1, readFileSync(uri.getFilePath(), 'utf8'));
        while (program.analyze()) {
            // Complete all analysis, including typing.Any's class metadata.
        }
        const diagnostics = program
            .getDiagnostics(config, false)
            .flatMap((row) => row.diagnostics.map((d) => d.message));
        assert.deepStrictEqual(diagnostics, ['Type of "answer" is "Any"']);
        const programRef = new WeakRef(program);
        const sourceRefs = program.getSourceFileInfoList().map((info) => new WeakRef(info.sourceFile));
        assert.ok(sourceRefs.length > 1, 'fixture must analyze imports as well as the consumer');
        assert.ok(programRef.deref() === program, 'positive live-owner control');
        return { programRef, sourceRefs };
    } finally {
        program.dispose();
        service.dispose();
    }
}

// The standard test command uses --expose-gc. Focused invocations without it
// explicitly skip this lifecycle test rather than claim to exercise collection.
const gcTest = global.gc ? test : test.skip;
gcTest('disposed Program is not rooted by the inherited-slots deferred callback', async () => {
    const refs = createDisposedProgram();
    for (let round = 0; round < 8; round++) {
        // WeakRef keeps dereferenced targets alive until the current job ends.
        await new Promise<void>((resolve) => setImmediate(resolve));
        global.gc!();
        global.gc!();
    }
    expect(Number(refs.programRef.deref() !== undefined)).toBe(0);
    expect(refs.sourceRefs.filter((ref) => ref.deref() !== undefined).length).toBe(0);
});
