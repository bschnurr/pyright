/*
 * packageVersion.ts
 * Copyright (c) Microsoft Corporation.
 * Licensed under the MIT license.
 *
 * Resolves installed package version strings from PEP 376 `.dist-info` metadata.
 */

import { ReadOnlyFileSystem } from '../common/fileSystem';
import { Uri } from '../common/uri/uri';

const distInfoSuffix = '.dist-info';
const metadataVersionRegex = /^Version:\s*(.+)$/m;

export type PackageVersionLookup = (moduleFileUri: Uri) => string | undefined;

export function createPackageVersionLookup(fs: ReadOnlyFileSystem): PackageVersionLookup {
    // Maps site-packages dir key -> Map<lowercase top-level package name, version string>.
    const dirVersionMaps = new Map<string, Map<string, string>>();
    const fileResultCache = new Map<string, string | undefined>();

    function getVersionMapForDirectory(dirUri: Uri): Map<string, string> {
        const cached = dirVersionMaps.get(dirUri.key);
        if (cached) {
            return cached;
        }

        const versionMap = new Map<string, string>();
        dirVersionMaps.set(dirUri.key, versionMap);

        let entries;
        try {
            entries = fs.readdirEntriesSync(dirUri);
        } catch {
            return versionMap;
        }

        for (const entry of entries) {
            if (!entry.name.endsWith(distInfoSuffix)) {
                continue;
            }
            if (!entry.isDirectory() && !entry.isSymbolicLink()) {
                continue;
            }

            const distInfoUri = dirUri.combinePaths(entry.name);
            const version = readVersionFromDistInfo(fs, distInfoUri, entry.name);
            if (!version) {
                continue;
            }

            const topLevelNames = readTopLevelNamesFromDistInfo(fs, distInfoUri, entry.name);
            for (const name of topLevelNames) {
                const lower = name.toLowerCase();
                if (!versionMap.has(lower)) {
                    versionMap.set(lower, version);
                }
            }
        }

        return versionMap;
    }

    return (moduleFileUri: Uri): string | undefined => {
        if (fileResultCache.has(moduleFileUri.key)) {
            return fileResultCache.get(moduleFileUri.key);
        }

        let pkgName: string | undefined;
        let containerDir: Uri | undefined;

        const fileName = moduleFileUri.fileName;
        if (fileName === '__init__.py' || fileName === '__init__.pyi') {
            const pkgDir = moduleFileUri.getDirectory();
            pkgName = pkgDir.fileName;
            containerDir = pkgDir.getDirectory();
        } else if (moduleFileUri.hasExtension('.py') || moduleFileUri.hasExtension('.pyi')) {
            pkgName = moduleFileUri.stripExtension().fileName;
            containerDir = moduleFileUri.getDirectory();
        }

        let version: string | undefined;
        if (pkgName && containerDir && !containerDir.isRoot()) {
            const versionMap = getVersionMapForDirectory(containerDir);
            version = versionMap.get(pkgName.toLowerCase());
        }

        fileResultCache.set(moduleFileUri.key, version);
        return version;
    };
}

function readVersionFromDistInfo(fs: ReadOnlyFileSystem, distInfoUri: Uri, distInfoName: string): string | undefined {
    try {
        const metadataUri = distInfoUri.combinePaths('METADATA');
        if (fs.existsSync(metadataUri)) {
            const content = fs.readFileSync(metadataUri, 'utf8');
            const match = metadataVersionRegex.exec(content);
            if (match && match[1]) {
                return match[1].trim();
            }
        }
    } catch {
        // Fall back to directory name parsing below.
    }

    // Fallback: `<name>-<version>.dist-info`
    const stem = distInfoName.slice(0, -distInfoSuffix.length);
    const dashIndex = stem.lastIndexOf('-');
    if (dashIndex > 0 && dashIndex < stem.length - 1) {
        return stem.slice(dashIndex + 1);
    }

    return undefined;
}

function readTopLevelNamesFromDistInfo(fs: ReadOnlyFileSystem, distInfoUri: Uri, distInfoName: string): string[] {
    const names = new Set<string>();

    // 1. Prefer `top_level.txt` if present.
    try {
        const topLevelUri = distInfoUri.combinePaths('top_level.txt');
        if (fs.existsSync(topLevelUri)) {
            const content = fs.readFileSync(topLevelUri, 'utf8');
            for (const line of content.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (trimmed) {
                    names.add(trimmed);
                }
            }
            if (names.size > 0) {
                return Array.from(names);
            }
        }
    } catch {
        // Ignore and fall back.
    }

    // 2. Normalize distribution name from `<name>-<version>.dist-info`.
    const stem = distInfoName.slice(0, -distInfoSuffix.length);
    const dashIndex = stem.lastIndexOf('-');
    if (dashIndex > 0) {
        const distName = stem.slice(0, dashIndex).replace(/[-.]+/g, '_');
        if (distName) {
            names.add(distName);
        }
    }

    // 3. Inspect `RECORD` for top-level packages/modules when `top_level.txt` is absent.
    try {
        const recordUri = distInfoUri.combinePaths('RECORD');
        if (fs.existsSync(recordUri)) {
            const content = fs.readFileSync(recordUri, 'utf8');
            for (const line of content.split(/\r?\n/)) {
                const commaIdx = line.indexOf(',');
                const relPath = (commaIdx >= 0 ? line.slice(0, commaIdx) : line).trim();
                if (!relPath || relPath.startsWith('..')) {
                    continue;
                }
                const slashIdx = relPath.indexOf('/');
                if (slashIdx > 0) {
                    const topDir = relPath.slice(0, slashIdx);
                    if (!topDir.endsWith(distInfoSuffix) && !topDir.endsWith('.data') && !topDir.endsWith('.libs')) {
                        const rest = relPath.slice(slashIdx + 1);
                        if (rest === '__init__.py' || rest === '__init__.pyi') {
                            names.add(topDir);
                        }
                    }
                } else if (relPath.endsWith('.py') || relPath.endsWith('.pyi')) {
                    names.add(relPath.replace(/\.pyi?$/, ''));
                }
            }
        }
    } catch {
        // Ignore.
    }

    return Array.from(names);
}
