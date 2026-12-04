/*
 * defineConstantCodeAction.test.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 *
 * Tests for the quick fix that adds a "defineConstant" entry to the config.
 */

import assert from 'assert';
import * as JSONC from 'jsonc-parser';
import { CancellationToken, CodeAction, CreateFile, TextDocumentEdit, TextEdit } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { Uri } from '../common/uri/uri';
import { CodeActionProvider } from '../languageService/codeActionProvider';
import {
    addDefineConstantToJsonConfig,
    addDefineConstantToPyprojectToml,
} from '../languageService/defineConstantCodeAction';
import { parseAndGetTestState, TestState } from './harness/fourslash/testState';

const pkgModule = `
// @filename: pkg.py
//// __version__: str = "1.0"
////
//// class Model:
////     def json(self) -> str: ...
`;

async function getCodeActions(state: TestState, markerName: string): Promise<CodeAction[]> {
    const marker = state.getMarkerByName(markerName);
    state.openFile(marker.fileName);
    state.analyze();

    const position = state.convertOffsetToPosition(marker.fileName, marker.position);
    return CodeActionProvider.getCodeActionsForPosition(
        state.workspace,
        marker.fileUri,
        { start: position, end: position },
        undefined,
        CancellationToken.None
    );
}

function applyConfigEdit(state: TestState, action: CodeAction, fileName: string): string {
    const uri = Uri.file(fileName, state.serviceProvider);
    const edits = Object.entries(action.edit?.changes ?? {}).find(([key]) =>
        Uri.parse(key, state.serviceProvider).equals(uri)
    )?.[1];
    assert(edits, `No edits for ${fileName}: ${JSON.stringify(action.edit)}`);

    const text = state.testFS.readFileSync(uri, 'utf8');
    return TextDocument.applyEdits(TextDocument.create('', 'plaintext', 0, text), edits);
}

function applyInsert(text: string, edit: { offset: number; length: number; text: string } | undefined) {
    assert(edit);
    return text.slice(0, edit.offset) + edit.text + text.slice(edit.offset + edit.length);
}

test('offers both values for a module-level bool guard and edits pyrightconfig.json', async () => {
    const code = `
// @filename: pyrightconfig.json
//// {
////     // Existing settings are preserved.
////     "reportMissingImports": "error"
//// }
${pkgModule}
// @filename: test.py
//// import pkg
////
//// PKG_V2 = pkg.__version__.startswith("2.")
////
//// def to_json(model: pkg.Model):
////     if PKG_V2:
////         return model./*marker*/model_dump_json()
////     return model.json()
    `;

    const state = parseAndGetTestState(code).state;
    const actions = await getCodeActions(state, 'marker');

    assert.deepStrictEqual(
        actions.map((a) => a.title),
        [
            'Assume "PKG_V2" is True (add to "defineConstant" in pyrightconfig.json)',
            'Assume "PKG_V2" is False (add to "defineConstant" in pyrightconfig.json)',
        ]
    );

    const configPath = state.getMarkerByName('marker').fileName.replace('test.py', 'pyrightconfig.json');
    const newText = applyConfigEdit(state, actions[1], configPath);
    assert(newText.includes('// Existing settings are preserved.'));
    assert.deepStrictEqual(JSONC.parse(newText), {
        reportMissingImports: 'error',
        defineConstant: { PKG_V2: false },
    });
});

test('handles negated member access guards in else and elif branches', async () => {
    const code = `
// @filename: pyrightconfig.json
//// {}
${pkgModule}
// @filename: compat.py
//// import pkg
////
//// IS_V1 = pkg.__version__.startswith("1.")
// @filename: test.py
//// import compat
//// import pkg
////
//// def to_json(model: pkg.Model):
////     if not compat.IS_V1:
////         return model.json()
////     elif model:
////         return model./*marker*/model_dump_json()
////     return ""
    `;

    const state = parseAndGetTestState(code).state;
    const actions = await getCodeActions(state, 'marker');

    assert.deepStrictEqual(
        actions.map((a) => a.title),
        [
            'Assume "IS_V1" is True (add to "defineConstant" in pyrightconfig.json)',
            'Assume "IS_V1" is False (add to "defineConstant" in pyrightconfig.json)',
        ]
    );
});

test('does not offer the fix for non-module guards or already defined constants', async () => {
    const code = `
// @filename: pyrightconfig.json
//// {
////     "defineConstant": { "DEFINED": true }
//// }
${pkgModule}
// @filename: test.py
//// import pkg
////
//// DEFINED = pkg.__version__.startswith("2.")
////
//// class Settings:
////     enabled: bool
////
//// def to_json(model: pkg.Model, flag: bool, settings: Settings):
////     if flag:
////         model./*param*/model_dump_json()
////     if settings.enabled:
////         model./*attribute*/model_dump_json()
////     if DEFINED:
////         model./*defined*/model_dump_json()
    `;

    const state = parseAndGetTestState(code).state;
    for (const marker of ['param', 'attribute', 'defined']) {
        assert.deepStrictEqual(await getCodeActions(state, marker), [], marker);
    }
});

test('creates pyrightconfig.json when no config file exists', async () => {
    const code = `
${pkgModule}
// @filename: test.py
//// import pkg
////
//// PKG_V2 = pkg.__version__.startswith("2.")
////
//// def to_json(model: pkg.Model):
////     if PKG_V2:
////         return model./*marker*/model_dump_json()
////     return model.json()
    `;

    const state = parseAndGetTestState(code).state;
    const actions = await getCodeActions(state, 'marker');
    assert.strictEqual(actions.length, 2);

    const documentChanges = actions[0].edit?.documentChanges;
    assert(documentChanges?.length === 2);
    assert(CreateFile.is(documentChanges[0]));
    assert(documentChanges[0].uri.endsWith('/pyrightconfig.json'));
    assert(TextDocumentEdit.is(documentChanges[1]));
    const edit = documentChanges[1].edits[0] as TextEdit;
    assert.deepStrictEqual(JSON.parse(edit.newText), { defineConstant: { PKG_V2: true } });
});

test('emits an information diagnostic on the guard and offers quick fixes on it', async () => {
    const code = `
// @filename: pyrightconfig.json
//// {}
${pkgModule}
// @filename: test.py
//// import pkg
////
//// PKG_V2 = pkg.__version__.startswith("2.")
////
//// def to_json(model: pkg.Model):
////     if /*guard*/PKG_V2:
////         return model.model_dump_json()
////     return model.json()
    `;

    const state = parseAndGetTestState(code).state;
    const marker = state.getMarkerByName('guard');
    state.openFile(marker.fileName);
    state.analyze();

    const diags = await state.workspace.service.getDiagnosticsForRange(
        marker.fileUri,
        {
            start: state.convertOffsetToPosition(marker.fileName, marker.position),
            end: state.convertOffsetToPosition(marker.fileName, marker.position),
        },
        CancellationToken.None
    );
    assert(
        diags.some((d) => d.message.includes('"PKG_V2" cannot be resolved statically')),
        `Expected information diagnostic on guard, got: ${diags.map((d) => d.message).join('; ')}`
    );

    const actions = await getCodeActions(state, 'guard');
    assert.strictEqual(actions.length, 2);
    assert.strictEqual(actions[0].title, 'Assume "PKG_V2" is True (add to "defineConstant" in pyrightconfig.json)');
    assert.strictEqual(actions[1].title, 'Assume "PKG_V2" is False (add to "defineConstant" in pyrightconfig.json)');
});

test('does not emit an information diagnostic when the guarded block has no errors', async () => {
    const code = `
// @filename: pyrightconfig.json
//// {}
${pkgModule}
// @filename: test.py
//// import pkg
////
//// PKG_V2 = pkg.__version__.startswith("2.")
////
//// def to_json(model: pkg.Model):
////     if /*guard*/PKG_V2:
////         return model.json()
////     return model.json()
    `;

    const state = parseAndGetTestState(code).state;
    const marker = state.getMarkerByName('guard');
    state.openFile(marker.fileName);
    state.analyze();

    const diags = await state.workspace.service.getDiagnosticsForRange(
        marker.fileUri,
        {
            start: state.convertOffsetToPosition(marker.fileName, marker.position),
            end: state.convertOffsetToPosition(marker.fileName, marker.position),
        },
        CancellationToken.None
    );
    assert.strictEqual(diags.length, 0);
});

test('uses .dist-info METADATA to hint the matching value and mark it preferred', async () => {
    const code = `
// @filename: pyrightconfig.json
//// { "extraPaths": ["site-packages"] }
// @filename: site-packages/pkg/__init__.py
//// __version__: str = "1.10.26"
//// class Model:
////     def json(self) -> str:
////         return "{}"
// @filename: site-packages/pkg-1.10.26.dist-info/METADATA
//// Metadata-Version: 2.1
//// Name: pkg
//// Version: 1.10.26
// @filename: test.py
//// import pkg
////
//// PKG_V2 = pkg.__version__.startswith("2.")
////
//// def to_json(model: pkg.Model):
////     if /*guard*/PKG_V2:
////         return model.model_dump_json()
////     return model.json()
    `;

    const state = parseAndGetTestState(code).state;
    const marker = state.getMarkerByName('guard');
    state.openFile(marker.fileName);
    state.analyze();

    const diags = await state.workspace.service.getDiagnosticsForRange(
        marker.fileUri,
        {
            start: state.convertOffsetToPosition(marker.fileName, marker.position),
            end: state.convertOffsetToPosition(marker.fileName, marker.position),
        },
        CancellationToken.None
    );
    assert(
        diags.some((d) => d.message.includes('installed "pkg" 1.10.26 evaluates it to False')),
        `Expected version-hinted information diagnostic, got: ${diags.map((d) => d.message).join('; ')}`
    );

    const actions = await getCodeActions(state, 'guard');
    assert.strictEqual(actions.length, 2);
    assert.strictEqual(actions[0].isPreferred, true);
    assert.strictEqual(
        actions[0].title,
        'Assume "PKG_V2" is False (matches installed "pkg" 1.10.26; add to "defineConstant" in pyrightconfig.json)'
    );
    assert.strictEqual(actions[1].isPreferred, undefined);
    assert.strictEqual(actions[1].title, 'Assume "PKG_V2" is True (add to "defineConstant" in pyrightconfig.json)');
});

describe('addDefineConstantToJsonConfig', () => {
    test('adds an entry to an existing defineConstant object', () => {
        const text = '{\n    "defineConstant": { "DEBUG": true }\n}\n';
        const result = applyInsert(text, addDefineConstantToJsonConfig(text, 'PKG_V2', false));
        assert.deepStrictEqual(JSONC.parse(result), { defineConstant: { DEBUG: true, PKG_V2: false } });
    });

    test('rejects invalid configs', () => {
        assert.strictEqual(addDefineConstantToJsonConfig('{ "defineConstant": [] }', 'X', true), undefined);
        assert.strictEqual(addDefineConstantToJsonConfig('{ "a": ', 'X', true), undefined);
    });
});

describe('addDefineConstantToPyprojectToml', () => {
    const cases: [string, string, string][] = [
        [
            'appends a section',
            '[project]\nname = "x"\n',
            '[project]\nname = "x"\n\n[tool.pyright]\ndefineConstant = { X = true }\n',
        ],
        [
            'appends to text without trailing newline',
            '[project]',
            '[project]\n\n[tool.pyright]\ndefineConstant = { X = true }\n',
        ],
        [
            'adds an inline table to an existing section',
            '[tool.pyright]\nstrict = ["src"]\n',
            '[tool.pyright]\ndefineConstant = { X = true }\nstrict = ["src"]\n',
        ],
        [
            'extends an inline table',
            '[tool.pyright]\ndefineConstant = { DEBUG = false }  # comment\n',
            '[tool.pyright]\ndefineConstant = { DEBUG = false, X = true }  # comment\n',
        ],
        [
            'fills an empty inline table',
            '[tool.pyright]\ndefineConstant = {}\n',
            '[tool.pyright]\ndefineConstant = { X = true }\n',
        ],
        [
            'extends a defineConstant section',
            '[tool.pyright.defineConstant]\nDEBUG = false\n',
            '[tool.pyright.defineConstant]\nX = true\nDEBUG = false\n',
        ],
        [
            'extends dotted keys',
            '[tool.pyright]\ndefineConstant.DEBUG = false\n[tool.other]\n',
            '[tool.pyright]\ndefineConstant.DEBUG = false\ndefineConstant.X = true\n[tool.other]\n',
        ],
        [
            'preserves CRLF',
            '[tool.pyright]\r\nstrict = []\r\n',
            '[tool.pyright]\r\ndefineConstant = { X = true }\r\nstrict = []\r\n',
        ],
    ];

    test.each(cases)('%s', (_, text, expected) => {
        assert.strictEqual(applyInsert(text, addDefineConstantToPyprojectToml(text, 'X', true)), expected);
    });

    test('rejects unrecognized layouts', () => {
        assert.strictEqual(
            addDefineConstantToPyprojectToml('[tool]\npyright = { strict = [] }\n', 'X', true),
            undefined
        );
        assert.strictEqual(
            addDefineConstantToPyprojectToml('[tool.pyright]\ndefineConstant = "bad"\n', 'X', true),
            undefined
        );
    });
});
