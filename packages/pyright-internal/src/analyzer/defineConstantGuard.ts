/*
 * defineConstantGuard.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 *
 * Detects module-level bool guards (such as version flags) that cannot be
 * resolved statically, and optionally infers the value matching an installed
 * package's `.dist-info/METADATA` version for `startswith(...)` guards.
 */

import { ReadOnlyFileSystem } from '../common/fileSystem';
import { ArgCategory, ExpressionNode, IfNode, ParseNode, ParseNodeType } from '../parser/parseNodes';
import { OperatorType } from '../parser/tokenizerTypes';
import { DeclarationType } from './declaration';
import { createPackageVersionLookup, PackageVersionLookup } from './packageVersion';
import { ScopeType } from './scope';
import { Symbol } from './symbol';
import { TypeEvaluator } from './typeEvaluatorTypes';
import { ClassType, isClassInstance, isModule, ModuleType } from './types';

export interface DefineConstantGuardHint {
    value: boolean;
    packageName: string;
    packageVersion: string;
}

export interface DefineConstantGuard {
    name: string;
    testExpr: ExpressionNode;
    ifNode: IfNode;
    hint?: DefineConstantGuardHint;
}

export function getEnclosingDefineConstantGuards(
    evaluator: TypeEvaluator,
    definedConstants: ReadonlyMap<string, boolean | string>,
    node: ParseNode,
    fs?: ReadOnlyFileSystem,
    includeTestExpr = false,
    packageVersionLookup?: PackageVersionLookup
): DefineConstantGuard[] {
    const guards: DefineConstantGuard[] = [];
    const seenTestExprIds = new Set<number>();
    let lookup = packageVersionLookup;

    let curNode: ParseNode = node;
    while (curNode.parent) {
        const parent = curNode.parent;
        if (
            parent.nodeType === ParseNodeType.If &&
            (curNode === parent.d.ifSuite ||
                curNode === parent.d.elseSuite ||
                (includeTestExpr && curNode === parent.d.testExpr))
        ) {
            if (!lookup && fs) {
                lookup = createPackageVersionLookup(fs);
            }
            const guard = getDefineConstantGuard(evaluator, definedConstants, parent, lookup);
            if (guard && !seenTestExprIds.has(guard.testExpr.id)) {
                seenTestExprIds.add(guard.testExpr.id);
                guards.push(guard);
            }
        }

        curNode = parent;
    }

    return guards;
}

export function getDefineConstantGuard(
    evaluator: TypeEvaluator,
    definedConstants: ReadonlyMap<string, boolean | string>,
    ifNode: IfNode,
    packageVersionLookup?: PackageVersionLookup
): DefineConstantGuard | undefined {
    let testExpr: ExpressionNode = ifNode.d.testExpr;
    while (testExpr.nodeType === ParseNodeType.UnaryOperation && testExpr.d.operator === OperatorType.Not) {
        testExpr = testExpr.d.expr;
    }

    let name: string;
    let symbol: Symbol | undefined;
    if (testExpr.nodeType === ParseNodeType.Name) {
        name = testExpr.d.value;
        const symbolWithScope = evaluator.lookUpSymbolRecursive(testExpr, name, /* honorCodeFlow */ false);
        if (symbolWithScope?.scope.type !== ScopeType.Module) {
            return undefined;
        }
        symbol = symbolWithScope.symbol;
    } else if (testExpr.nodeType === ParseNodeType.MemberAccess) {
        name = testExpr.d.member.d.value;
        const leftType = evaluator.getType(testExpr.d.leftExpr);
        if (!leftType || !isModule(leftType)) {
            return undefined;
        }
        symbol = ModuleType.getField(leftType, name);
    } else {
        return undefined;
    }

    if (name === 'TYPE_CHECKING' || definedConstants.has(name)) {
        return undefined;
    }

    // A literal bool is already narrowed by the evaluator, so only a
    // non-literal bool leaves both branches reachable.
    const type = evaluator.getType(testExpr);
    if (!type || !isClassInstance(type) || !ClassType.isBuiltIn(type, 'bool') || type.priv.literalValue !== undefined) {
        return undefined;
    }

    const hint =
        symbol && packageVersionLookup ? _inferVersionGuardHint(evaluator, symbol, packageVersionLookup) : undefined;
    return { name, testExpr, ifNode, hint };
}

function _inferVersionGuardHint(
    evaluator: TypeEvaluator,
    symbol: Symbol,
    packageVersionLookup: PackageVersionLookup
): DefineConstantGuardHint | undefined {
    const decls = symbol.getDeclarations();
    if (decls.length !== 1 || decls[0].type !== DeclarationType.Variable || !decls[0].inferredTypeSource) {
        return undefined;
    }

    let expr: ParseNode = decls[0].inferredTypeSource;
    let negated = false;
    while (expr.nodeType === ParseNodeType.UnaryOperation && expr.d.operator === OperatorType.Not) {
        negated = !negated;
        expr = expr.d.expr;
    }

    if (expr.nodeType !== ParseNodeType.Call) {
        return undefined;
    }

    if (
        expr.d.leftExpr.nodeType !== ParseNodeType.MemberAccess ||
        expr.d.leftExpr.d.member.d.value !== 'startswith' ||
        expr.d.args.length !== 1 ||
        expr.d.args[0].d.argCategory !== ArgCategory.Simple ||
        expr.d.args[0].d.name
    ) {
        return undefined;
    }

    const receiver = expr.d.leftExpr.d.leftExpr;
    if (receiver.nodeType !== ParseNodeType.MemberAccess || receiver.d.member.d.value !== '__version__') {
        return undefined;
    }

    const moduleType = evaluator.getType(receiver.d.leftExpr);
    if (!moduleType || !isModule(moduleType) || moduleType.priv.fileUri.isEmpty()) {
        return undefined;
    }

    const packageVersion = packageVersionLookup(moduleType.priv.fileUri);
    if (packageVersion === undefined) {
        return undefined;
    }

    const prefixType = evaluator.getType(expr.d.args[0].d.valueExpr);
    if (!prefixType || !isClassInstance(prefixType)) {
        return undefined;
    }

    const prefixes = _extractStringLiteralPrefixes(prefixType);
    if (!prefixes) {
        return undefined;
    }

    const match = prefixes.some((prefix) => packageVersion.startsWith(prefix));
    const packageName =
        moduleType.priv.moduleName ||
        (moduleType.priv.fileUri.fileName.startsWith('__init__.')
            ? moduleType.priv.fileUri.getDirectory().fileName
            : moduleType.priv.fileUri.stripExtension().fileName);

    return {
        value: negated ? !match : match,
        packageName,
        packageVersion,
    };
}

function _extractStringLiteralPrefixes(prefixType: ClassType): string[] | undefined {
    if (ClassType.isBuiltIn(prefixType, 'str') && typeof prefixType.priv.literalValue === 'string') {
        return [prefixType.priv.literalValue];
    }

    if (ClassType.isTupleClass(prefixType) && prefixType.priv.tupleTypeArgs) {
        const prefixes: string[] = [];
        for (const tupleArg of prefixType.priv.tupleTypeArgs) {
            if (
                tupleArg.isUnbounded ||
                !isClassInstance(tupleArg.type) ||
                !ClassType.isBuiltIn(tupleArg.type, 'str') ||
                typeof tupleArg.type.priv.literalValue !== 'string'
            ) {
                return undefined;
            }
            prefixes.push(tupleArg.type.priv.literalValue);
        }
        return prefixes;
    }

    return undefined;
}
