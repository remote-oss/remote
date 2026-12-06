/**
 * @fileoverview public-surface: the CI check that no file a user can read carries wording of the process (ADR-0008,
 * decision 5), and that no source of remote-ssh or lib-ssh uses a chat or language-model API (the no-chat rule). It reads each
 * package's README, changelog, manifest, string tables, localisation bundles, grammars and language configuration, and
 * the user documentation under docs/<extension>/. Source comments are checked by the `comments/public-surface` lint
 * rule with the same term list. An extension's README and CHANGELOG, its marketplace page and that page's Changelog tab,
 * also carry no heading about testing and no word of the testing (#3834).
 *
 *     node tools/public-surface.ts
 */

import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {forbiddenMatches} from './public-surface-terms.ts';
import {
  isLibraryFolder,
  isMainModule,
  isServiceFolder,
  packageFolders,
  REPOSITORY_ROOT,
  sortedEntries,
} from './repository.ts';

/** The files of a package that ship or describe it, by name. */
const PACKAGE_FILES =
  /^(README.*|CHANGELOG.*|package(\.nls.*)?\.json|language-configuration\.json)$/;

/** The package's icon source beside its shipped PNG: text, so it is scanned like the shipped text; the PNG is binary and no scan reads it. */
const PACKAGE_ICON_SOURCE = /^icon\.svg$/;

/** The texts at the repository root that a user reads: the README, the contributing guide and the development guide. */
const ROOT_TEXTS = ['README.md', 'CONTRIBUTING.md', 'DEVELOPMENT.md'];

/** The folders of a package whose files all ship. */
const PACKAGE_FOLDERS = ['l10n', 'syntaxes', 'translations'];

/** The fixtures of a package that ship with it (ADR-0008: the stripped identifier inventories of the fidelity tests). */
const FIXTURE_FOLDER = path.join('test', 'fixtures');

/** The identifier inventory of a package, when the package ships one. */
function inventoryFixture(fixtureFolder: string): string[] {
  const file = path.join(fixtureFolder, 'identity-inventory.json');
  return existsSync(file) ? [file] : [];
}

/** Third-party texts keep their own words (ADR-0008, decision 5). */
const THIRD_PARTY_FILE = /^(LICENSE|NOTICE|ThirdPartyNotices)/;

/** The folders under docs/ that are design documents, outside the product voice (ADR-0008, decision 4 as amended). */
const PRIVATE_DOCS = new Set(['architecture', 'adr']);

function filesBelow(directory: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  return sortedEntries(directory).flatMap(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(full) : [full];
  });
}

/** A path as a finding names it: `/`-separated on every client, so the text of a finding does not change with the machine. */
function findingPath(file: string): string {
  return file.split(path.sep).join('/');
}

/** The shipped and user-facing files under `root`, as paths relative to it. */
function surfaceFiles(root: string): string[] {
  const absolute: string[] = [];
  for (const name of ROOT_TEXTS) {
    if (existsSync(path.join(root, name))) {
      absolute.push(path.join(root, name));
    }
  }
  // An editor can leave a name or a tool comment in the metadata of an SVG, so the sources of the images are read; the
  // PNGs carry no text.
  absolute.push(
    ...filesBelow(path.join(root, 'assets')).filter(file =>
      file.endsWith('.svg'),
    ),
  );
  absolute.push(...filesBelow(path.join(root, '.github')));
  // A service ships to no user, so its files are not shipped text (ADR-0015).
  for (const folder of packageFolders(root).filter(
    name => !isServiceFolder(name),
  )) {
    const directory = path.join(root, 'packages', folder);
    absolute.push(
      ...sortedEntries(directory)
        .filter(
          entry =>
            entry.isFile() &&
            (PACKAGE_FILES.test(entry.name) ||
              PACKAGE_ICON_SOURCE.test(entry.name)),
        )
        .map(entry => path.join(directory, entry.name)),
      ...PACKAGE_FOLDERS.flatMap(name =>
        filesBelow(path.join(directory, name)),
      ),
      // The stripped identifier inventory a fidelity test compares against (ADR-0008, ruled 2026-10-09).
      ...inventoryFixture(path.join(directory, FIXTURE_FOLDER)),
    );
  }
  const docs = path.join(root, 'docs');
  if (existsSync(docs)) {
    for (const entry of sortedEntries(docs)) {
      if (entry.isDirectory() && !PRIVATE_DOCS.has(entry.name)) {
        absolute.push(...filesBelow(path.join(docs, entry.name)));
      }
    }
  }
  return absolute
    .filter(file => !THIRD_PARTY_FILE.test(path.basename(file)))
    .map(file => findingPath(path.relative(root, file)));
}

/** An address on the short-link service of another vendor, which no shipped text may send a user to. */
const REFERENCE_ADDRESS = /https?:\/\/aka\.ms\/[^\s)"'<>]*/g;

/** The packages the no-chat rule keeps free of chat and language-model APIs. */
const NO_CHAT_PACKAGES = ['remote-ssh', 'lib-ssh'];

/** A form of chat or language-model API in source text, by its name and the pattern that finds it. */
const CHAT_SOURCE_FORMS = [
  {name: 'vscode.chat', pattern: /\bvscode\.chat\b/g},
  {name: 'vscode.lm', pattern: /\bvscode\.lm\b/g},
  {
    name: 'chat.createChatParticipant',
    pattern: /\bchat\.createChatParticipant\b/g,
  },
  {name: 'lm.selectChatModels', pattern: /\blm\.selectChatModels\b/g},
];

/** A dependency name that is a chat or prompt library. */
const CHAT_DEPENDENCIES = new Set([
  '@vscode/prompt-tsx',
  '@vscode/chat-extension-utils',
  'openai',
  '@azure/openai',
  '@anthropic-ai/sdk',
  'ai',
  'langchain',
]);

/** The dependency scopes whose libraries are all chat or language-model. */
const CHAT_DEPENDENCY_SCOPES = ['@langchain/', '@ai-sdk/'];

/**
 * One finding per form of chat or language-model use in the source under `packages/remote-ssh` and `packages/lib-ssh`,
 * and per banned dependency in their manifests (the no-chat rule).
 */
export function chatUsages(root: string): string[] {
  const problems: string[] = [];
  for (const folder of NO_CHAT_PACKAGES) {
    for (const file of filesBelow(path.join(root, 'packages', folder, 'src'))) {
      const relative = findingPath(path.relative(root, file));
      const text = readFileSync(file, 'utf8');
      for (const form of CHAT_SOURCE_FORMS) {
        for (const match of text.matchAll(form.pattern)) {
          problems.push(
            `${relative}:${String(lineOf(text, match.index))}: '${form.name}' (F-3907: no chat or language-model use)`,
          );
        }
      }
    }
    const manifest = path.join(root, 'packages', folder, 'package.json');
    if (existsSync(manifest)) {
      const text = readFileSync(manifest, 'utf8');
      const dependencies =
        (JSON.parse(text) as {dependencies?: Record<string, string>})
          .dependencies ?? {};
      for (const name of Object.keys(dependencies).sort()) {
        const banned =
          CHAT_DEPENDENCIES.has(name) ||
          CHAT_DEPENDENCY_SCOPES.some(scope => name.startsWith(scope));
        if (banned) {
          const line =
            text.split('\n').findIndex(each => each.includes(`"${name}":`)) + 1;
          problems.push(
            `${findingPath(path.relative(root, manifest))}:${String(line)}: '${name}' (F-3907: no chat or language-model use)`,
          );
        }
      }
    }
  }
  return problems;
}

/** An extension's marketplace texts: its README, the page's description, and its CHANGELOG, the page's Changelog tab. */
const MARKETPLACE_FILES = /^(README|CHANGELOG)(\..+)?$/;

/** A heading about how the product is tested, which a marketplace page doesn't carry. */
const TESTING_HEADING =
  /^#{1,6}[ \t][^\n]*?(?:tested|test coverage|how we test)[^\n]*$/gim;

/** The words of the testing behind the product, which a marketplace page doesn't carry. */
const TESTING_TERMS: readonly RegExp[] = [
  /\bharness(?:es)?\b/gi,
  /\bacceptance\s+suites?\b/gi,
  /\bconformance\b/gi,
  /\btest\s+runs?\b/gi,
  /\bhosted\s+runners?\b/gi,
  /\btest\s+machines?\b/gi,
];

/** The marketplace texts of each extension under `root` (a package that is neither a library nor a service), as paths relative to it. */
export function marketplaceTexts(root: string): string[] {
  return packageFolders(root)
    .filter(name => !isLibraryFolder(name) && !isServiceFolder(name))
    .flatMap(folder =>
      sortedEntries(path.join(root, 'packages', folder))
        .filter(entry => entry.isFile() && MARKETPLACE_FILES.test(entry.name))
        .map(entry => findingPath(path.join('packages', folder, entry.name))),
    );
}

/** One finding per heading about testing and per word of the testing in the marketplace texts under `root`, in the order they appear in each file. */
export function marketplaceTestWording(root: string): string[] {
  return marketplaceTexts(root).flatMap(file => {
    const text = readFileSync(path.join(root, file), 'utf8');
    const found = [
      ...[...text.matchAll(TESTING_HEADING)].map(match => ({
        index: match.index,
        problem: `'${match[0].trim()}' is a heading about testing; the marketplace page and its Changelog tab describe the product`,
      })),
      ...TESTING_TERMS.flatMap(pattern =>
        [...text.matchAll(pattern)].map(match => ({
          index: match.index,
          problem: `'${match[0].replace(/\s+/g, ' ')}' is a word of the testing; the marketplace page and its Changelog tab describe the product`,
        })),
      ),
    ].sort((left, right) => left.index - right.index);
    return found.map(
      each => `${file}:${String(lineOf(text, each.index))}: ${each.problem}`,
    );
  });
}

/** The line of the character at `index` in `text`. */
function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

/**
 * One line per forbidden word or phrase, and per short-link address of another vendor, in the shipped and user-facing
 * files under `root`, and per heading about testing and word of the testing in an extension's marketplace texts.
 */
export function checkPublicSurface(root: string): string[] {
  const problems: string[] = [];
  for (const file of surfaceFiles(root)) {
    const text = readFileSync(path.join(root, file), 'utf8');
    for (const match of forbiddenMatches(text)) {
      problems.push(
        `${file}:${String(lineOf(text, match.index))}: '${match.term}' is wording of the process; shipped text presents the product (ADR-0008)`,
      );
    }
    for (const match of text.matchAll(REFERENCE_ADDRESS)) {
      problems.push(
        `${file}:${String(lineOf(text, match.index))}: '${match[0]}' is an address of another vendor's short-link service; shipped text links to our own pages`,
      );
    }
  }
  problems.push(...chatUsages(root));
  problems.push(...marketplaceTestWording(root));
  return problems;
}

if (isMainModule(import.meta.url)) {
  const problems = checkPublicSurface(REPOSITORY_ROOT);
  for (const problem of problems) {
    console.error(`public-surface: ${problem}`);
  }
  if (problems.length === 0) {
    console.log('public-surface: ok');
  }
  process.exitCode = problems.length === 0 ? 0 : 1;
}
