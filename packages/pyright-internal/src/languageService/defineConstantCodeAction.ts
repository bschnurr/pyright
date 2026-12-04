/*
 * defineConstantCodeAction.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 *
 * Offers quick fixes that add a "defineConstant" entry to the project
 * configuration when a diagnostic is reported inside a branch guarded by
 * a module-level bool (for example, "if PACKAGE_V2:"). Pyright cannot
 * statically evaluate such a guard, so it analyzes both branches.
 */

import * as JSONC from 'jsonc-parser';
import {
    CancellationToken,
    CodeAction,
    CodeActionKind,
    CreateFile,
    TextDocumentEdit,
    TextEdit,
    WorkspaceEdit,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { DefineConstantGuard, getEnclosingDefineConstantGuards } from '../analyzer/defineConstantGuard';
import { createPackageVersionLookup } from '../analyzer/packageVersion';
import * as ParseTreeUtils from '../analyzer/parseTreeUtils';
import { throwIfCancellationRequested } from '../common/cancellationUtils';
import { ConfigOptions } from '../common/configOptions';
import { Diagnostic, DiagnosticCategory } from '../common/diagnostic';
import { ProgramView } from '../common/extensibility';
import { ReadOnlyFileSystem } from '../common/fileSystem';
import { configFileName, pyprojectTomlName } from '../common/pathConsts';
import { convertPositionToOffset } from '../common/positionUtils';
import { Uri } from '../common/uri/uri';
import { convertUriToLspUriString } from '../common/uri/uriUtils';
import { Localizer } from '../localization/localize';

interface InsertEdit {
    offset: number;
    length: number;
    text: string;
}

export function getDefineConstantCodeActions(
    program: ProgramView,
    fileUri: Uri,
    diagnostics: readonly Diagnostic[],
    token: CancellationToken
): CodeAction[] {
    const evaluator = program.evaluator;
    const parseResults = program.getParseResults(fileUri);
    if (!evaluator || !parseResults) {
        return [];
    }

    const packageVersionLookup = createPackageVersionLookup(program.fileSystem);
    const guardsByName = new Map<string, DefineConstantGuard>();

    for (const diag of diagnostics) {
        throwIfCancellationRequested(token);

        if (
            diag.category !== DiagnosticCategory.Error &&
            diag.category !== DiagnosticCategory.Warning &&
            diag.category !== DiagnosticCategory.Information
        ) {
            continue;
        }

        const offset = convertPositionToOffset(diag.range.start, parseResults.tokenizerOutput.lines);
        if (offset === undefined) {
            continue;
        }

        const node = ParseTreeUtils.findNodeByOffset(parseResults.parserOutput.parseTree, offset);
        if (node) {
            const guards = getEnclosingDefineConstantGuards(
                evaluator,
                program.configOptions.defineConstant,
                node,
                program.fileSystem,
                /* includeTestExpr */ diag.category === DiagnosticCategory.Information,
                packageVersionLookup
            );
            for (const guard of guards) {
                const existing = guardsByName.get(guard.name);
                if (!existing || (!existing.hint && guard.hint)) {
                    guardsByName.set(guard.name, guard);
                }
            }
        }
    }

    const codeActions: CodeAction[] = [];
    for (const guard of guardsByName.values()) {
        const values = guard.hint ? [guard.hint.value, !guard.hint.value] : [true, false];
        for (const value of values) {
            const configEdit = _createConfigEdit(program.fileSystem, program.configOptions, guard.name, value);
            if (!configEdit) {
                return [];
            }

            const isHintMatch = guard.hint !== undefined && value === guard.hint.value;
            const title = isHintMatch
                ? Localizer.CodeAction.addDefineConstantWithHint().format({
                      name: guard.name,
                      value: value ? 'True' : 'False',
                      package: guard.hint!.packageName,
                      version: guard.hint!.packageVersion,
                      configFile: configEdit.fileUri.fileName,
                  })
                : Localizer.CodeAction.addDefineConstant().format({
                      name: guard.name,
                      value: value ? 'True' : 'False',
                      configFile: configEdit.fileUri.fileName,
                  });

            const action = CodeAction.create(title, configEdit.edit, CodeActionKind.QuickFix);
            if (isHintMatch) {
                action.isPreferred = true;
            }
            codeActions.push(action);
        }
    }

    return codeActions;
}

function _createConfigEdit(
    fs: ReadOnlyFileSystem,
    configOptions: ConfigOptions,
    name: string,
    value: boolean
): { fileUri: Uri; edit: WorkspaceEdit } | undefined {
    let configUri = configOptions.configFileSource;
    if (!configUri) {
        configUri = [configFileName, pyprojectTomlName]
            .map((fileName) => configOptions.projectRoot.combinePaths(fileName))
            .find((uri) => fs.existsSync(uri));
    }

    if (!configUri) {
        const newConfigUri = configOptions.projectRoot.combinePaths(configFileName);
        const lspUri = convertUriToLspUriString(fs, newConfigUri);
        const text = JSON.stringify({ defineConstant: { [name]: value } }, undefined, 4) + '\n';
        return {
            fileUri: newConfigUri,
            edit: {
                documentChanges: [
                    CreateFile.create(lspUri, { ignoreIfExists: true }),
                    TextDocumentEdit.create({ uri: lspUri, version: null }, [
                        TextEdit.insert({ line: 0, character: 0 }, text),
                    ]),
                ],
            },
        };
    }

    let text: string;
    try {
        text = fs.readFileSync(configUri, 'utf8');
    } catch {
        return undefined;
    }

    const insertEdit = configUri.lastExtension.endsWith('.toml')
        ? addDefineConstantToPyprojectToml(text, name, value)
        : addDefineConstantToJsonConfig(text, name, value);
    if (!insertEdit) {
        return undefined;
    }

    const document = TextDocument.create('', 'plaintext', 0, text);
    const range = {
        start: document.positionAt(insertEdit.offset),
        end: document.positionAt(insertEdit.offset + insertEdit.length),
    };

    return {
        fileUri: configUri,
        edit: {
            changes: { [convertUriToLspUriString(fs, configUri)]: [TextEdit.replace(range, insertEdit.text)] },
        },
    };
}

export function addDefineConstantToJsonConfig(text: string, name: string, value: boolean): InsertEdit | undefined {
    const errors: JSONC.ParseError[] = [];
    const root = JSONC.parseTree(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 || root?.type !== 'object') {
        return undefined;
    }

    const existing = JSONC.findNodeAtLocation(root, ['defineConstant']);
    if (existing && existing.type !== 'object') {
        return undefined;
    }

    const indentMatch = text.match(/^([ \t]+)\S/m);
    const indent = indentMatch?.[1] ?? '    ';
    const edits = JSONC.modify(text, ['defineConstant', name], value, {
        formattingOptions: {
            insertSpaces: !indent.startsWith('\t'),
            tabSize: indent.startsWith('\t') ? 1 : indent.length,
            eol: text.includes('\r\n') ? '\r\n' : '\n',
        },
    });

    if (edits.length !== 1) {
        return undefined;
    }

    return { offset: edits[0].offset, length: edits[0].length, text: edits[0].content };
}

// Performs a line-based edit that preserves the formatting and comments of
// the file. Returns undefined for layouts it does not recognize.
export function addDefineConstantToPyprojectToml(text: string, name: string, value: boolean): InsertEdit | undefined {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const entry = `${name} = ${value}`;

    const lines: { text: string; start: number; end: number }[] = [];
    const lineRegex = /[^\r\n]*(\r\n|\n|$)/g;
    let match: RegExpExecArray | null;
    while ((match = lineRegex.exec(text)) !== null && match.index < text.length) {
        const lineText = match[0].replace(/\r?\n$/, '');
        lines.push({ text: lineText, start: match.index, end: match.index + match[0].length });
        if (match[0].length === 0) {
            break;
        }
    }

    const getHeader = (lineText: string) => {
        const headerMatch = lineText.match(/^\s*\[([^[\]]+)\]\s*(#.*)?$/);
        return headerMatch ? headerMatch[1].replace(/[\s"']/g, '') : undefined;
    };

    // Inserts text at the start of the line following the given line.
    const insertAfterLine = (lineIndex: number, insertText: string): InsertEdit => {
        const line = lines[lineIndex];
        if (line.end === line.start + line.text.length) {
            // Last line without a trailing newline.
            return { offset: line.end, length: 0, text: eol + insertText };
        }

        return { offset: line.end, length: 0, text: insertText + eol };
    };

    const defineConstantIndex = lines.findIndex((l) => getHeader(l.text) === 'tool.pyright.defineConstant');
    if (defineConstantIndex >= 0) {
        return insertAfterLine(defineConstantIndex, entry);
    }

    const pyrightIndex = lines.findIndex((l) => getHeader(l.text) === 'tool.pyright');
    if (pyrightIndex < 0) {
        // Pyright settings might be specified using dotted keys or inline
        // tables. Do not attempt to modify these.
        if (/^\s*(tool\s*\.\s*)?pyright\s*[.=]/m.test(text) || /^\s*\[\s*tool\s*\.\s*pyright\s*\./m.test(text)) {
            return undefined;
        }

        const separator = text.length === 0 ? '' : text.endsWith('\n') ? eol : eol + eol;
        return {
            offset: text.length,
            length: 0,
            text: `${separator}[tool.pyright]${eol}defineConstant = { ${entry} }${eol}`,
        };
    }

    let lastDottedIndex = -1;
    for (let i = pyrightIndex + 1; i < lines.length && !/^\s*\[/.test(lines[i].text); i++) {
        const lineText = lines[i].text;
        const inlineMatch = lineText.match(/^(\s*defineConstant\s*=\s*\{)([^}]*)\}/);
        if (inlineMatch) {
            const contentStart = lines[i].start + inlineMatch[1].length;
            const content = inlineMatch[2];
            if (content.trim().length === 0) {
                return { offset: contentStart, length: content.length, text: ` ${entry} ` };
            }

            const trimmedLength = content.trimEnd().length;
            return { offset: contentStart + trimmedLength, length: 0, text: `, ${entry}` };
        }

        if (/^\s*defineConstant\s*\./.test(lineText)) {
            lastDottedIndex = i;
        } else if (/^\s*defineConstant\b/.test(lineText)) {
            return undefined;
        }
    }

    if (lastDottedIndex >= 0) {
        const indent = lines[lastDottedIndex].text.match(/^\s*/)![0];
        return insertAfterLine(lastDottedIndex, `${indent}defineConstant.${entry}`);
    }

    return insertAfterLine(pyrightIndex, `defineConstant = { ${entry} }`);
}
