/**
 * @fileoverview The identifier lists the catalogue and the published inventory hold for one package: the input
 * `check-identifiers` holds the package's manifest to, kind by kind (commands, settings, views, authorities).
 */

import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {messageOf} from './repository.ts';

/**
 * The kinds of identifiers a manifest contributes that can be recorded: the catalogue's surfaces hold commands,
 * settings, views and authorities, the inventory holds commands and settings, and the invented ledger names
 * commands, settings and views. A language id is a kind of none of the three, so the check keeps languages out
 * rather than failing the packages that ship one with no way to record it.
 */
export const REFERENCE_KINDS = [
  'commands',
  'settings',
  'views',
  'authorities',
] as const;

/** One of REFERENCE_KINDS. */
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** The identifiers of one package's record, by kind. */
export type ReferenceIdentifiers = Record<ReferenceKind, Set<string>>;

/** The empty record: nothing is recorded for the package. */
export function emptyReference(): ReferenceIdentifiers {
  return {
    commands: new Set(),
    settings: new Set(),
    views: new Set(),
    authorities: new Set(),
  };
}

/** Adds one package's identifier lists to another, kind by kind. */
function addAll(
  target: ReferenceIdentifiers,
  source: ReferenceIdentifiers,
): void {
  for (const kind of REFERENCE_KINDS) {
    for (const identifier of source[kind]) {
      target[kind].add(identifier);
    }
  }
}

/** The catalogue files that record the package: `<folder>-<n>.json` under docs/architecture/catalogue. */
export function catalogueFiles(root: string, folder: string): string[] {
  const catalogue = path.join(root, 'docs', 'architecture', 'catalogue');
  if (!existsSync(catalogue)) {
    return [];
  }
  const own = new RegExp(
    `^${folder.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}-\\d+\\.json$`,
  );
  return readdirSync(catalogue)
    .filter(name => own.test(name))
    .sort()
    .map(name => path.join(catalogue, name));
}

/**
 * The surfaces one catalogue file lists for the checked kinds. An entry may list other keys, like `menus` and
 * `other`; those are prose and no identifier list, so they stay out.
 */
function catalogueCardSurfaces(
  file: string,
  cards: unknown,
): ReferenceIdentifiers {
  if (!Array.isArray(cards)) {
    throw new Error(`${file}: the catalogue must list its cards as an array`);
  }
  const reference = emptyReference();
  for (const card of cards) {
    if (typeof card !== 'object' || card === null) {
      throw new Error(`${file}: a catalogue card must be an object`);
    }
    const surfaces = (card as Record<string, unknown>).surfaces;
    if (surfaces === undefined) {
      continue;
    }
    if (
      typeof surfaces !== 'object' ||
      surfaces === null ||
      Array.isArray(surfaces)
    ) {
      throw new Error(`${file}: a card's surfaces must be an object`);
    }
    const listed = surfaces as Record<string, unknown>;
    for (const kind of REFERENCE_KINDS) {
      const identifiers = listed[kind];
      if (identifiers === undefined) {
        continue;
      }
      if (!Array.isArray(identifiers)) {
        throw new Error(
          `${file}: a card's ${kind} surfaces must be an array of ids`,
        );
      }
      for (const identifier of identifiers) {
        if (typeof identifier !== 'string') {
          throw new Error(
            `${file}: a card's ${kind} surfaces must be an array of ids`,
          );
        }
        reference[kind].add(identifier);
      }
    }
  }
  return reference;
}

/**
 * The published inventory a package ships under test/fixtures/identity-inventory.json: its command ids and setting
 * keys join the record; the other lists (menus, context keys, activation events) are not manifest identifiers.
 */
function inventoryIdentifiers(
  file: string,
  inventory: unknown,
): ReferenceIdentifiers {
  if (
    typeof inventory !== 'object' ||
    inventory === null ||
    Array.isArray(inventory)
  ) {
    throw new Error(`${file}: the inventory must be an object`);
  }
  const reference = emptyReference();
  const recorded = inventory as Record<string, unknown>;
  for (const [kind, field] of [
    ['commands', 'id'],
    ['settings', 'key'],
  ] as Array<[ReferenceKind, string]>) {
    const entries = recorded[kind];
    if (entries === undefined) {
      continue;
    }
    if (!Array.isArray(entries)) {
      throw new Error(`${file}: the inventory's ${kind} must be an array`);
    }
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) {
        throw new Error(
          `${file}: an inventory ${kind} entry must be an object`,
        );
      }
      const identifier = (entry as Record<string, unknown>)[field];
      if (typeof identifier !== 'string') {
        throw new Error(
          `${file}: an inventory ${kind} entry must name its ${field}`,
        );
      }
      reference[kind].add(identifier);
    }
  }
  return reference;
}

/** The json of one input file; a parse error names the file. */
function readReferenceJson(file: string, absolute: string): unknown {
  try {
    return JSON.parse(readFileSync(absolute, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${messageOf(error)}`, {cause: error});
  }
}

/**
 * The identifier lists of packages/<folder>: the catalogue's surfaces for the package, joined by the published
 * inventory when one ships. Throws naming the file when the json is unreadable or a listed entry is not an id.
 */
export function referenceIdentifiers(
  root: string,
  folder: string,
): ReferenceIdentifiers {
  const reference = emptyReference();
  for (const file of catalogueFiles(root, folder)) {
    addAll(
      reference,
      catalogueCardSurfaces(
        path.relative(root, file),
        readReferenceJson(path.relative(root, file), file),
      ),
    );
  }
  const inventoryFile = path.join(
    root,
    'packages',
    folder,
    'test',
    'fixtures',
    'identity-inventory.json',
  );
  if (existsSync(inventoryFile)) {
    addAll(
      reference,
      inventoryIdentifiers(
        path.relative(root, inventoryFile),
        readReferenceJson(path.relative(root, inventoryFile), inventoryFile),
      ),
    );
  }
  return reference;
}
