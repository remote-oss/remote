/**
 * @fileoverview vsix-rules: the release's packaging rules checked against each VSIX's manifest and file list before
 * `vsce package` runs: the MIT licence, no terms or notices files, the shipped identity, the editor floor, the icon and the l10n folder
 * the manifest names.
 */

import {EDITOR_ENGINE} from './editor-floor.ts';

/** The extensions release 1 and 0.2 ship, and WSL and the tunnels client, by `${publisher}.${name}`. */
export const SHIPPED_EXTENSION_IDS: readonly string[] = [
  'remote-oss.remote-containers',
  'remote-oss.remote-server',
  'remote-oss.remote-ssh',
  'remote-oss.remote-ssh-edit',
  'remote-oss.remote-explorer',
  'remote-oss.vscode-remote-extensionpack',
  'remote-oss.remote-wsl',
];

/**
 * The VSIX-relative folders of the open-source dependencies we bundle, whose licence and notice files ship with
 * the bundle (their licences require the notices to accompany every redistribution, ADR-0005). A new bundle gets
 * its own entry.
 */
export const BUNDLED_DEPENDENCY_FOLDERS = ['dist/devcontainers-cli/'];

/** The extension ids whose VSIX must not hold the English base table: the locale bundles ship, the base stays in the repository (tooling-41). */
export const BASE_BUNDLE_LEFT_OUT: readonly string[] = [
  'remote-oss.remote-containers',
];

/**
 * The marketplace banner colour of each shipped extension, from the user's icon table: a manifest that declares a
 * `galleryBanner` must hold the colour of its own extension.
 */
export const GALLERY_BANNER_COLOURS: Readonly<Record<string, string>> = {
  'remote-oss.remote-containers': '#E2552B',
  'remote-oss.remote-explorer': '#C9357F',
  'remote-oss.vscode-remote-extensionpack': '#0E9F77',
  'remote-oss.remote-server': '#4A5868',
  'remote-oss.remote-ssh-edit': '#6B4FD8',
  'remote-oss.remote-ssh': '#CF8A00',
  'remote-oss.remote-wsl': '#1C7FD6',
};

/** The manifest fields the rules read. */
export interface VsixManifest {
  name?: string;
  publisher?: string;
  license?: string;
  icon?: string;
  l10n?: string;
  galleryBanner?: {color?: string; theme?: string};
  engines?: {vscode?: string};
}

/** Whether the file's base name is an l10n table by the VS Code naming: the base table or a locale bundle. */
function isL10nTable(file: string): boolean {
  return /^bundle\.l10n(\..+)?\.json$/u.test(baseName(file));
}

/** The l10n folder the manifest names, without a leading `./` or a trailing `/`. */
function namedL10nFolder(declared: string): string {
  return declared.replace(/^\.\//u, '').replace(/\/$/u, '');
}

/** The base name of a listed file. */
function baseName(file: string): string {
  return file.split(/[\\/]/).pop() ?? '';
}

/** A terms or notices file by the rule's own names, base name as listed. */
const TERMS_OR_NOTICES =
  /^(ThirdPartyNotices|EULA|LICENSE[-_.]?(MS|Microsoft))/i;

/** The plain licence and notices names a bundled dependency's folder keeps. */
const BUNDLED_NOTICE_NAME = /^(ThirdPartyNotices|LICENSE)/i;

/** The vendor's licence names the bundle folder's allowance never covers. */
const MICROSOFT_LICENCE = /^LICENSE[-_.]?(MS|Microsoft)/i;

/** Whether the listed path sits under one of the bundled dependency folders. */
function underBundledDependency(file: string): boolean {
  return BUNDLED_DEPENDENCY_FOLDERS.some(folder => file.startsWith(folder));
}

/**
 * Whether the file is a bundled dependency's own licence or notices file: under its folder, a plain `LICENSE` or
 * `ThirdPartyNotices` name, never the vendor's licence names and never `.rtf`.
 */
function bundledNotice(file: string): boolean {
  const base = baseName(file);
  return (
    underBundledDependency(file) &&
    BUNDLED_NOTICE_NAME.test(base) &&
    !MICROSOFT_LICENCE.test(base) &&
    !base.endsWith('.rtf')
  );
}

/** The release's packaging problems of the VSIX that `packages/<folder>` would write; an empty list packs. */
export function vsixProblems(
  folder: string,
  manifest: VsixManifest,
  files: readonly string[],
): string[] {
  const problems: string[] = [];
  if (manifest.license !== 'MIT') {
    problems.push(`packages/${folder}: the license is not MIT`);
  }
  if (
    !files.some(
      file =>
        file === 'LICENSE' || file === 'LICENSE.md' || file === 'LICENSE.txt',
    )
  ) {
    problems.push(
      `packages/${folder}: no LICENSE, LICENSE.md or LICENSE.txt at the package root`,
    );
  }
  for (const file of files) {
    if (bundledNotice(file)) {
      continue;
    }
    const base = baseName(file);
    if (
      TERMS_OR_NOTICES.test(base) ||
      base.endsWith('.rtf') ||
      base === 'MAINTAINERS.md'
    ) {
      problems.push(`packages/${folder}: the VSIX holds ${file}`);
    }
  }
  if (manifest.publisher !== 'remote-oss') {
    problems.push(`packages/${folder}: the publisher is not remote-oss`);
  }
  const extensionId = `${manifest.publisher ?? ''}.${manifest.name ?? ''}`;
  if (!SHIPPED_EXTENSION_IDS.includes(extensionId)) {
    problems.push(
      `packages/${folder}: ${extensionId} is not a shipped extension id`,
    );
  }
  if (manifest.engines?.vscode !== EDITOR_ENGINE) {
    problems.push(`packages/${folder}: engines.vscode is not ${EDITOR_ENGINE}`);
  }
  if (manifest.icon !== undefined) {
    if (!files.includes(manifest.icon)) {
      problems.push(
        `packages/${folder}: the icon ${manifest.icon} is not in the VSIX`,
      );
    }
    if (!manifest.icon.endsWith('.png')) {
      problems.push(
        `packages/${folder}: the icon ${manifest.icon} is not a PNG`,
      );
    }
  }
  if (manifest.galleryBanner !== undefined) {
    const colour = GALLERY_BANNER_COLOURS[extensionId];
    if (colour !== undefined && manifest.galleryBanner.color !== colour) {
      problems.push(
        `packages/${folder}: the galleryBanner colour is ${manifest.galleryBanner.color ?? 'none'}, the table holds ${colour}`,
      );
    }
  }
  if (manifest.l10n !== undefined) {
    const l10nFolder = namedL10nFolder(manifest.l10n);
    for (const file of files) {
      if (isL10nTable(file) && !file.startsWith(`${l10nFolder}/`)) {
        problems.push(
          `packages/${folder}: ${file} is an l10n table outside ${l10nFolder}, the folder the manifest names`,
        );
      }
    }
  }
  if (
    BASE_BUNDLE_LEFT_OUT.includes(extensionId) &&
    files.includes('l10n/bundle.l10n.json')
  ) {
    problems.push(
      `packages/${folder}: ${extensionId} ships l10n/bundle.l10n.json, the English base table; only its locale bundles ship`,
    );
  }
  return problems;
}
