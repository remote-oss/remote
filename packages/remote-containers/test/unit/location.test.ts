import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import type {RootEntry} from '../../src/authoring/curated-templates.ts';
import {
  askLocation,
  type LocationChoice,
  type LocationPorts,
} from '../../src/authoring/location.ts';
import {FakeLocationPicker} from './template-picker.fixture.ts';

const NEVER = new AbortController().signal;

const FOLDER = '/home/a/app';

/** The configs folder of the fake store, and the marker file of a slot in it, as the client's path module writes them. */
const STORE_CONFIGS = path.join('/store', 'configs');

function markerFileOf(slot: string): string {
  return path.join(
    STORE_CONFIGS,
    slot,
    '.devcontainer',
    '.devcontainer-internal.json',
  );
}

const EXISTS = 'Configuration already exists';
const WORKSPACE = 'Add configuration to workspace';
const USER_DATA = 'Add configuration to user data folder';

/** What the folder and the store hold, for one run of the stage. */
interface Scene {
  root: RootEntry[];
  inside: RootEntry[];
  markers: Record<string, string>;
  /** The listed roots of a multi-root workspace, each with the entries its folder lists. */
  roots: Record<string, RootEntry[]>;
}

/** Runs the stage over `scene`; `answer` plays the user on the picker, or hides it for Escape. */
async function asked(
  scene: Partial<Scene>,
  answer: (picker: FakeLocationPicker) => void,
  cancellation: AbortSignal = NEVER,
): Promise<{result: LocationChoice; picker: FakeLocationPicker}> {
  const picker = new FakeLocationPicker();
  const markers = scene.markers ?? {};
  const location: LocationPorts = {
    createQuickPick: () => picker,
    storeRoot: STORE_CONFIGS,
    store: {
      folderNames: () =>
        Promise.resolve([
          ...new Set(
            Object.keys(markers).map(file =>
              file
                .slice(STORE_CONFIGS.length + 1)
                .split(path.sep, 1)
                .join(''),
            ),
          ),
        ]),
      readText: file => Promise.resolve(markers[file]),
    },
    home: '/home/a',
  };
  const running = askLocation(
    location,
    {
      title: 'Add Dev Container Configuration Files',
      folder: FOLDER,
      facts: {rootEntries: scene.root ?? [], files: [], truncated: false},
      files: {
        list: folder =>
          Promise.resolve(
            folder === path.join(FOLDER, '.devcontainer')
              ? (scene.inside ?? [])
              : (scene.roots?.[folder] ?? []),
          ),
      },
      roots: Object.keys(scene.roots ?? {}),
      translate: template => template,
    },
    cancellation,
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  answer(picker);
  return {result: await running, picker};
}

function markerOf(folder: string): string {
  return `// Maintained by the Dev Container extension\n${JSON.stringify({rootFolder: folder})}\n`;
}

const OWN_MARKER = {
  [markerFileOf('app')]: markerOf('/home/a/app'),
};

describe('the location stage of the wizard (card containers-91)', () => {
  it('F-0801 AC-3: the pick has the title, the placeholder, the two rows with their detail lines, the first focused, and no buttons', async () => {
    const {picker} = await asked({}, each => {
      each.hide();
    });
    deepStrictEqual(
      [
        picker.title,
        picker.placeholder,
        picker.items,
        picker.activeItems.map(each => each.label),
      ],
      [
        'Add Dev Container Configuration Files',
        'Where would you like to create your container configuration?',
        [
          {
            label: WORKSPACE,
            detail:
              'This allows you to share the configuration with others via source control',
            place: 'workspace',
          },
          {
            label: USER_DATA,
            detail:
              'This avoids having outgoing changes in your workspace folder',
            place: 'userData',
          },
        ],
        [WORKSPACE],
      ],
    );
  });

  it('F-0801 AC-3: Escape ends the wizard cancelled, and so does an abort', async () => {
    const escaped = await asked({}, each => {
      each.hide();
    });
    const abort = new AbortController();
    const aborted = await asked(
      {},
      () => {
        abort.abort();
      },
      abort.signal,
    );
    deepStrictEqual(
      [escaped.result, aborted.result],
      [{kind: 'cancelled'}, {kind: 'cancelled'}],
    );
  });

  it('F-0302 AC-30: the workspace row carries "Configuration already exists" for a root .devcontainer.json or a .devcontainer/devcontainer.json, and the user data row for a slot of the folder', async () => {
    const cases: Array<[Partial<Scene>, Array<string | undefined>]> = [
      [{}, [undefined, undefined]],
      [
        {root: [{name: '.devcontainer.json', kind: 'file'}]},
        [EXISTS, undefined],
      ],
      [
        {inside: [{name: 'devcontainer.json', kind: 'file'}]},
        [EXISTS, undefined],
      ],
      [{markers: OWN_MARKER}, [undefined, EXISTS]],
      [
        {
          root: [{name: '.devcontainer.json', kind: 'file'}],
          markers: OWN_MARKER,
        },
        [EXISTS, EXISTS],
      ],
    ];
    const seen: Array<Array<string | undefined>> = [];
    for (const [scene] of cases) {
      const {picker} = await asked(scene, each => {
        each.hide();
      });
      seen.push(picker.items.map(each => each.description));
    }
    deepStrictEqual(
      seen,
      cases.map(([, expected]) => expected),
    );
  });

  it('F-0801 6.8 step 3: in a multi-root workspace the configuration beside its file marks the row, and a root with one of its own hides the mark', async () => {
    const own: RootEntry[] = [{name: '.devcontainer.json', kind: 'file'}];
    async function rows(scene: Partial<Scene>): Promise<string | undefined> {
      const {picker} = await asked(scene, each => {
        each.hide();
      });
      return picker.items[0]?.description;
    }
    deepStrictEqual(
      [
        await rows({root: own, roots: {'/home/a/one': [], '/home/a/two': []}}),
        await rows({root: own, roots: {'/home/a/one': own, '/home/a/two': []}}),
        await rows({roots: {'/home/a/one': own}}),
      ],
      [EXISTS, undefined, undefined],
    );
  });

  it('F-0801 AC-3: a folder or a file of another kind in the places of the configuration does not count as one', async () => {
    const {picker} = await asked(
      {
        root: [{name: '.devcontainer.json', kind: 'folder'}],
        inside: [{name: 'devcontainer.json', kind: 'folder'}],
      },
      each => {
        each.hide();
      },
    );
    deepStrictEqual(
      picker.items.map(each => each.description),
      [undefined, undefined],
    );
  });

  it('F-0801 BR-4: the workspace row gives the workspace target', async () => {
    const {result} = await asked({}, each => {
      each.accept(WORKSPACE);
    });
    deepStrictEqual(result, {kind: 'workspace'});
  });

  it('F-0302 AC-35: the user data row gives the folder’s own slot when it has one', async () => {
    const {result} = await asked({markers: OWN_MARKER}, each => {
      each.accept(USER_DATA);
    });
    deepStrictEqual(result, {kind: 'userData', slot: 'app'});
  });

  it('F-0302 AC-15: the user data row gives a new slot, -2 when the name is taken by another folder', async () => {
    const taken = {
      [markerFileOf('app')]: markerOf('/home/b/app'),
    };
    const fresh = await asked({}, each => {
      each.accept(USER_DATA);
    });
    const collided = await asked({markers: taken}, each => {
      each.accept(USER_DATA);
    });
    deepStrictEqual(
      [
        fresh.result,
        collided.result,
        collided.picker.items.map(each => each.description),
      ],
      [
        {kind: 'userData', slot: 'app'},
        {kind: 'userData', slot: 'app-2'},
        [undefined, undefined],
      ],
    );
  });

  it('F-0801 AC-3: accepting with nothing selected keeps the pick open', async () => {
    const {picker, result} = await asked({}, each => {
      each.accept('nothing');
      each.accept(WORKSPACE);
    });
    deepStrictEqual([picker.hidden, result], [true, {kind: 'workspace'}]);
  });
});
