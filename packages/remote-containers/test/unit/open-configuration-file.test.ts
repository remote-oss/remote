import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  storeRootOf,
  type StoreFiles,
} from '../../src/authoring/user-data-store.ts';
import {storedCandidate} from '../../src/config/stored-candidate.ts';
import type {PickerAnswer} from '../../src/config/choose-configuration.ts';
import type {Candidate} from '../../src/config/discovery.ts';
import {
  type OpenFileOutcome,
  openConfigurationFile,
} from '../../src/config/open-configuration-file.ts';

const FOLDER = '/w/p';
const MAIN = `${FOLDER}/.devcontainer/devcontainer.json`;
const BETA = `${FOLDER}/.devcontainer/beta/devcontainer.json`;
const STORED = '/data/slot/devcontainer.json';
const MIRRORED_ONE = '/mirror/z/devcontainer.json';
const MIRRORED_TWO = '/mirror/a/devcontainer.json';

/** A candidate outside the folder, as the store of user data and the mirrored folders give one. */
function outside(file: string, place: Candidate['place']): Candidate {
  return {file, relative: file, place};
}

interface Scene {
  /** The folder's files, by absolute path, with their text. */
  files: Record<string, string>;
  stored: Candidate | undefined;
  mirrored: Candidate[];
  answer: PickerAnswer;
  /** The roots of a workspace of several folders, read in place of the one folder. */
  roots: string[];
}

/** Opens the folder over `scene`; what the surfaces showed, in order, and how it ended. */
async function opened(
  scene: Partial<Scene>,
): Promise<{outcome: OpenFileOutcome; seen: unknown[]}> {
  const files = scene.files ?? {};
  const seen: unknown[] = [];
  const outcome = await openConfigurationFile(
    {
      files: {
        list: folder =>
          Promise.resolve(
            [
              ...new Set(
                Object.keys(files)
                  .filter(file => file.startsWith(`${folder}/`))
                  .map(
                    file => file.slice(folder.length + 1).split('/')[0] ?? '',
                  ),
              ),
            ].map(name => ({
              name,
              kind: Object.keys(files).some(file =>
                file.startsWith(`${folder}/${name}/`),
              )
                ? ('folder' as const)
                : ('file' as const),
            })),
          ),
        read: file =>
          Promise.resolve(
            file in files
              ? new TextEncoder().encode(files[file])
              : ('unreadable' as const),
          ),
        exists: file => Promise.resolve(file in files),
      },
      surfaces: {
        pick: (rows, placeholder, tooltip, title) => {
          seen.push({rows, placeholder, tooltip, title});
          return Promise.resolve(scene.answer ?? {kind: 'dismissed'});
        },
        openPreview: file => {
          seen.push(`preview ${file}`);
          return Promise.resolve();
        },
      },
      compare: (left, right) => left.localeCompare(right),
      stored: () => Promise.resolve(scene.stored),
      mirrored: () => Promise.resolve(scene.mirrored ?? []),
      useTemplate: folder => {
        seen.push(`wizard ${folder}`);
        return Promise.resolve();
      },
      translate: template => template,
      logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
    },
    FOLDER,
    scene.roots,
  );
  return {outcome, seen};
}

describe('Open Container Configuration File over a folder (F-0812 card #4295)', () => {
  it('F-0812 AC-1 (c4295-list-one): the one configuration of the folder opens at once as a preview, with no picker and no wizard', async () => {
    const {outcome, seen} = await opened({files: {[MAIN]: '{"image":"i"}'}});
    deepStrictEqual(
      [outcome, seen],
      [{kind: 'opened', file: MAIN}, [`preview ${MAIN}`]],
    );
  });

  it('F-0812 AC-34 (c4295-list-order): the user-data candidate comes first, the mirrored ones next in the order of the setting whatever their labels, and the folder’s own last, and the picker is the one of F-0301 with an Open File button', async () => {
    const {seen} = await opened({
      files: {
        [MAIN]: '{"name":"Main","image":"i"}',
        [BETA]: '{"name":"Beta","image":"i"}',
        [STORED]: '{"name":"Stored"}',
        [MIRRORED_ONE]: '{"name":"Zed"}',
        [MIRRORED_TWO]: '{"name":"Aye"}',
      },
      stored: outside(STORED, {kind: 'stored', slot: 'one'}),
      mirrored: [
        outside(MIRRORED_ONE, {kind: 'main'}),
        outside(MIRRORED_TWO, {kind: 'main'}),
      ],
      answer: {kind: 'dismissed'},
    });
    deepStrictEqual(seen, [
      {
        rows: [
          {label: 'Stored', description: STORED},
          {label: 'Zed', description: MIRRORED_ONE},
          {label: 'Aye', description: MIRRORED_TWO},
          {label: 'Main', description: '.devcontainer/devcontainer.json'},
          {label: 'Beta', description: '.devcontainer/beta/devcontainer.json'},
        ],
        placeholder: 'Select a devcontainer.json file.',
        tooltip: 'Open File',
        title: undefined,
      },
    ]);
  });

  it('F-0812 AC-34 (c4295-list-absolute): the row of the user’s data, as the store gives it under the home folder, and the row of a mirrored folder are described by their absolute path, not by a ~ path, and the folder’s own by its relative one', async () => {
    const configs = path.join('/home/u/.store', 'configs');
    const slotFolder = path.join(configs, 'app', '.devcontainer');
    const slotFile = path.join(slotFolder, 'devcontainer.json');
    const marker = `// Maintained by the Dev Container extension\n${JSON.stringify({rootFolder: FOLDER})}\n`;
    const text: Record<string, string> = {
      [path.join(slotFolder, '.devcontainer-internal.json')]: marker,
      [slotFile]: '{"name":"Stored"}',
    };
    const store: StoreFiles = {
      folderNames: () => Promise.resolve(['app']),
      readText: file => Promise.resolve(text[file]),
    };
    const stored = await storedCandidate(
      {root: storeRootOf('/home/u/.store'), store, home: '/home/u'},
      FOLDER,
    );
    const {seen} = await opened({
      files: {
        [MAIN]: '{"name":"Main"}',
        [slotFile]: text[slotFile] ?? '',
        [MIRRORED_ONE]: '{"name":"Mirror"}',
      },
      stored,
      mirrored: [
        {
          file: MIRRORED_ONE,
          relative: '~/mirror/z/devcontainer.json',
          place: {kind: 'main'},
        },
      ],
      answer: {kind: 'dismissed'},
    });
    deepStrictEqual((seen[0] as {rows: unknown[]}).rows, [
      {label: 'Stored', description: slotFile},
      {label: 'Mirror', description: MIRRORED_ONE},
      {label: 'Main', description: '.devcontainer/devcontainer.json'},
    ]);
  });

  it('F-0812 AC-30 (c4295-list-roots-part): the configurations of the roots of a workspace are listed together, each described by its absolute path since the roots share their relative ones', async () => {
    const other = '/w/q/.devcontainer/devcontainer.json';
    const {seen} = await opened({
      files: {[MAIN]: '{"name":"Main"}', [other]: '{"name":"Other"}'},
      roots: [FOLDER, '/w/q'],
      answer: {kind: 'dismissed'},
    });
    deepStrictEqual((seen[0] as {rows: unknown[]}).rows, [
      {label: 'Main', description: MAIN},
      {label: 'Other', description: other},
    ]);
  });

  it('F-0812 AC-5 (c4295-list-picked): a picked row, or its Open File button, opens that file as a preview, and Escape opens nothing', async () => {
    const files = {[MAIN]: '{"image":"i"}', [BETA]: '{"image":"i"}'};
    const picked = await opened({files, answer: {kind: 'picked', index: 1}});
    const button = await opened({files, answer: {kind: 'openFile', index: 0}});
    const escaped = await opened({files, answer: {kind: 'dismissed'}});
    deepStrictEqual(
      [
        picked.outcome,
        picked.seen.at(-1),
        button.outcome,
        button.seen.at(-1),
        escaped.outcome,
        escaped.seen.filter(each => typeof each === 'string'),
      ],
      [
        {kind: 'opened', file: BETA},
        `preview ${BETA}`,
        {kind: 'opened', file: MAIN},
        `preview ${MAIN}`,
        {kind: 'dismissed'},
        [],
      ],
    );
  });

  it('F-0812 AC-12 (c4295-list-mirrored-first-part): a mirrored file and the folder’s own one are two rows, the mirrored one first, and a file found twice counts once', async () => {
    const {seen} = await opened({
      files: {[MAIN]: '{"name":"Own"}', [MIRRORED_ONE]: '{"name":"Mirror"}'},
      mirrored: [
        outside(MIRRORED_ONE, {kind: 'main'}),
        outside(MIRRORED_ONE, {kind: 'main'}),
      ],
      answer: {kind: 'dismissed'},
    });
    deepStrictEqual(
      (seen[0] as {rows: Array<{label: string}>}).rows.map(
        entry => entry.label,
      ),
      ['Mirror', 'Own'],
    );
  });

  it('F-0812 7.E1 (c4295-list-none): a folder with no configuration anywhere starts the wizard and opens nothing', async () => {
    const {outcome, seen} = await opened({files: {}});
    deepStrictEqual([outcome, seen], [{kind: 'wizard'}, [`wizard ${FOLDER}`]]);
  });
});
