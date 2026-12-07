import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {OpenFileOutcome} from '../../src/config/open-configuration-file.ts';
import {recoveryConfigFileOf} from '../../src/volumes/recovery-container.ts';
import {
  type AttachConfigCommandPorts,
  type ConfigPickItem,
  type HeldConfig,
  attachConfigCommandsOf,
  imageLabelOf,
  newFileText,
} from '../../src/attach/config-commands.ts';

const STORAGE = '/storage';
const NAME_FILE = path.join(STORAGE, 'nameConfigs', 'web.json');
const IMAGE_FILE = path.join(STORAGE, 'imageConfigs', 'alpine%3alatest.json');

interface World {
  /** The files by path. */
  files: Map<string, string>;
  /** What the window showed: previews, modals, notifications and the picker's entries. */
  seen: string[];
  commands: ReturnType<typeof attachConfigCommandsOf>;
}

/** A window of kind `remote` over an in-memory profile; the picker answers with the entry labelled `choose`. */
function worldOf(options: {
  remote?: string | undefined;
  attached?: boolean;
  files?: Record<string, string>;
  platform?: NodeJS.Platform;
  choose?: string;
  /** What opening the window's own folder gives; none when the window has no folder of its own. */
  folderOpens?: OpenFileOutcome;
  /** The configuration the window's dev container holds. */
  held?: HeldConfig;
}): World {
  const files = new Map(Object.entries(options.files ?? {}));
  const seen: string[] = [];
  const ports: AttachConfigCommandPorts = {
    remoteName: () => options.remote,
    attached: () =>
      options.attached === false
        ? undefined
        : {image: 'alpine:latest', name: 'web'},
    storage: STORAGE,
    platform: options.platform ?? 'linux',
    exists: file => Promise.resolve(files.has(file)),
    filesIn: folder =>
      Promise.resolve(
        [...files.keys()]
          .filter(file => path.dirname(file) === folder)
          .map(file => path.basename(file)),
      ),
    createUnlessThere: (file, text) => {
      if (!files.has(file)) {
        files.set(file, text);
      }
      return Promise.resolve();
    },
    reveal: file => {
      seen.push(`preview ${file}`);
      return Promise.resolve();
    },
    held: () => options.held,
    revealInContainer: file => {
      seen.push(`container preview ${file}`);
      return Promise.resolve();
    },
    openPicker: placeholder => {
      let filled: readonly ConfigPickItem[] = [];
      return {
        fill: items => {
          filled = items;
          seen.push(
            `picker ${placeholder}: ${items.map(item => item.label).join(' | ')}`,
          );
        },
        get chosen() {
          return Promise.resolve(
            filled.find(item => item.label === options.choose),
          );
        },
        close: () => {
          seen.push('picker closed');
        },
      };
    },
    showModal: (detail, button) => {
      seen.push(`modal ${detail} | ${button}`);
      return Promise.resolve(undefined);
    },
    openFolderFile: () => Promise.resolve(options.folderOpens ?? undefined),
    compare: (first, second) =>
      first.localeCompare(second, undefined, {sensitivity: 'accent'}),
    translate: template => template,
    logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
  };
  return {files, seen, commands: attachConfigCommandsOf(ports)};
}

describe('the commands of the attach configuration files (card #3829, brief-attach §5)', () => {
  it('F-0602 AC-2, BR-3, BR-5 (c3829-named): "Open Named Container Configuration File" makes the name file as an opening brace, a line end and a closing brace, never copied from the image file, and opens it as a preview', async () => {
    const {commands, files, seen} = worldOf({
      remote: 'attached-container',
      files: {[IMAGE_FILE]: '{"workspaceFolder": "/root"}'},
    });
    const outcome = await commands.openNamed();
    deepStrictEqual(
      [outcome, files.get(NAME_FILE), files.get(IMAGE_FILE), seen],
      [
        {kind: 'opened', file: NAME_FILE, created: true},
        '{\n}',
        '{"workspaceFolder": "/root"}',
        [`preview ${NAME_FILE}`],
      ],
    );
  });

  it('F-0602 AC-39, BR-3 (c3829-named-again): running it again opens the name file unchanged, and the new file has CRLF on Windows', async () => {
    const existing = worldOf({
      remote: 'attached-container',
      files: {[NAME_FILE]: '{"remoteUser": "root"}'},
    });
    const windows = worldOf({remote: 'attached-container', platform: 'win32'});
    await windows.commands.openNamed();
    deepStrictEqual(
      [
        await existing.commands.openNamed(),
        existing.files.get(NAME_FILE),
        windows.files.get(NAME_FILE),
        newFileText('darwin'),
      ],
      [
        {kind: 'opened', file: NAME_FILE, created: false},
        '{"remoteUser": "root"}',
        '{\r\n}',
        '{\n}',
      ],
    );
  });

  it('F-0602 AC-12, AC-55, AC-56, 7.E1, 6.5 (c3829-named-context): outside an attached Docker container window the command shows the modal of S230 with one button OK and writes no file: a Kubernetes window, a local one, a dev container one', async () => {
    const windows = [
      worldOf({remote: 'k8s-container'}),
      worldOf({remote: undefined, attached: false}),
      worldOf({remote: 'dev-container', attached: false}),
    ];
    const outcomes = [];
    for (const each of windows) {
      outcomes.push(await each.commands.openNamed());
    }
    deepStrictEqual(
      [
        outcomes,
        windows.map(each => each.seen),
        windows.map(each => each.files.size),
      ],
      [
        [
          {kind: 'outOfContext'},
          {kind: 'outOfContext'},
          {kind: 'outOfContext'},
        ],
        windows.map(() => [
          'modal Named configurations are only available for Docker containers. | OK',
        ]),
        [0, 0, 0],
      ],
    );
  });

  it('F-0602 AC-12 (c3829-named-k8s): in a window attached to a Kubernetes pod the by-name command shows the modal "Named configurations are only available for Docker containers." with the one button OK and creates no file', async () => {
    const windowOfPod = worldOf({remote: 'k8s-container'});
    const outcome = await windowOfPod.commands.openNamed();
    deepStrictEqual(
      [outcome, windowOfPod.seen, windowOfPod.files.size],
      [
        {kind: 'outOfContext'},
        [
          'modal Named configurations are only available for Docker containers. | OK',
        ],
        0,
      ],
    );
  });

  it('F-0602 7.E1 (c3829-named-early): an attached window that has no container yet shows nothing and writes nothing', async () => {
    const early = worldOf({remote: 'attached-container', attached: false});
    deepStrictEqual(
      [await early.commands.openNamed(), early.seen, early.files.size],
      [{kind: 'outOfContext'}, [], 0],
    );
  });

  it('F-0602 AC-1, AC-27, BR-1, BR-6 (c3829-applicable): "Open Container Configuration File" opens the image file made as an opening brace and a closing brace when there is none, and the name file as soon as it exists', async () => {
    const world = worldOf({remote: 'attached-container'});
    const first = await world.commands.openApplicable();
    await world.commands.openNamed();
    const second = await world.commands.openApplicable();
    deepStrictEqual(
      [first, world.files.get(IMAGE_FILE), second],
      [
        {kind: 'opened', file: IMAGE_FILE, created: true},
        '{\n}',
        {kind: 'opened', file: NAME_FILE, created: false},
      ],
    );
  });

  it('F-0812 AC-1 (c4295-folder-windows-part): in a local, WSL, SSH or tunnel window the command opens the window’s own folder’s file, and in one with no folder of its own it does nothing', async () => {
    const opens: OpenFileOutcome = {kind: 'opened', file: '/w/p/a.json'};
    const outcomes = [];
    for (const remote of [undefined, 'wsl', 'ssh-remote', 'tunnel']) {
      outcomes.push(
        await worldOf({
          remote,
          attached: false,
          folderOpens: opens,
        }).commands.openApplicable(),
        await worldOf({remote, attached: false}).commands.openApplicable(),
      );
    }
    deepStrictEqual(
      outcomes,
      [undefined, 'wsl', 'ssh-remote', 'tunnel'].flatMap(() => [
        {kind: 'folder', result: opens},
        {kind: 'outOfContext'},
      ]),
    );
  });

  it('F-0812 AC-20 (c4295-applicable-context): 7.E2 and 7.E3, in a window that is not attached to a container it does nothing: no file, no notification, no dialog and no picker', async () => {
    const windows = [
      'dev-container',
      'k8s-container',
      'apple-container',
      'exec',
      'wsl',
      undefined,
    ].map(remote => worldOf({remote, attached: false}));
    const outcomes = [];
    for (const each of windows) {
      outcomes.push(await each.commands.openApplicable());
    }
    deepStrictEqual(
      [
        outcomes,
        windows.map(each => each.seen),
        windows.map(each => each.files.size),
      ],
      [
        windows.map(() => ({kind: 'outOfContext'})),
        windows.map(() => []),
        windows.map(() => 0),
      ],
    );
  });

  it('F-0812 AC-6, AC-29 (c4295-dev-container-held-part): in a dev-container window the command opens the file the connection was made for, a mirrored one included, with no discovery and no picker', async () => {
    const mirrored = '/mirror/github.com/o/r/.devcontainer/devcontainer.json';
    const world = worldOf({
      remote: 'dev-container',
      attached: false,
      held: {configFile: mirrored, workspaceFolder: '/workspaces/r'},
      folderOpens: {kind: 'wizard'},
      files: {'/workspaces/r/.devcontainer/devcontainer.json': '{}'},
    });
    deepStrictEqual(
      [await world.commands.openApplicable(), world.seen],
      [
        {kind: 'opened', file: mirrored, created: false},
        [`preview ${mirrored}`],
      ],
    );
  });

  it('F-0812 AC-39 (c4295-recovery-clone-file-part): in a recovery window the command opens the clone’s own configuration in the container, never the synthetic file the connection was made for', async () => {
    const synthetic = recoveryConfigFileOf(STORAGE, '1.2.3', 'volume-one');
    const world = worldOf({
      remote: 'dev-container',
      attached: false,
      held: {configFile: synthetic, workspaceFolder: '/workspaces/repo'},
    });
    const clone = '/workspaces/repo/.devcontainer/devcontainer.json';
    deepStrictEqual(
      [await world.commands.openApplicable(), world.seen],
      [
        {kind: 'opened', file: clone, created: false},
        [`container preview ${clone}`],
      ],
    );
  });

  it('F-0812 AC-6 (c4295-dev-container-none-part): a dev-container window that holds no connection yet does nothing', async () => {
    const world = worldOf({remote: 'dev-container', attached: false});
    deepStrictEqual(
      [await world.commands.openApplicable(), world.seen],
      [{kind: 'outOfContext'}, []],
    );
  });

  it('F-0602 AC-9 (c3829-picker): the picker lists the name files, then the image files with decoded labels, each group by the collation and not by creation, and skips what is not a .json file', async () => {
    const world = worldOf({
      remote: undefined,
      attached: false,
      choose: 'web',
      files: {
        [path.join(STORAGE, 'nameConfigs', 'Zebra-x.json')]: '{}',
        [path.join(STORAGE, 'nameConfigs', 'apple-x.json')]: '{}',
        [NAME_FILE]: '{}',
        [path.join(STORAGE, 'nameConfigs', 'notes.txt')]: 'x',
        [IMAGE_FILE]: '{}',
        [path.join(
          STORAGE,
          'imageConfigs',
          'localhost%3a5000%2fa_b.c%3aV1.0_X.json',
        )]: '{}',
        [path.join(STORAGE, 'imageConfigs', 'Busybox.json')]: '{}',
      },
    });
    const outcome = await world.commands.openPicked();
    deepStrictEqual(
      [world.seen, outcome],
      [
        [
          'picker Choose a configuration file: apple-x | web | Zebra-x | alpine:latest | Busybox | localhost:5000/a_b.c:V1.0_X',
          `preview ${NAME_FILE}`,
        ],
        {kind: 'opened', file: NAME_FILE, created: false},
      ],
    );
  });

  it('F-0602 AC-10 (c3829-picker-none): with no file in the profile the one entry is "No configuration found."; choosing it closes the picker and opens nothing', async () => {
    const world = worldOf({
      remote: undefined,
      attached: false,
      choose: 'No configuration found.',
    });
    deepStrictEqual(
      [await world.commands.openPicked(), world.seen, world.files.size],
      [
        {kind: 'nothing'},
        [
          'picker Choose a configuration file: No configuration found.',
          'picker closed',
        ],
        0,
      ],
    );
  });

  it('F-0602 AC-9 (c3829-picker-escape): leaving the picker opens nothing', async () => {
    const world = worldOf({remote: undefined, files: {[NAME_FILE]: '{}'}});
    deepStrictEqual(
      [await world.commands.openPicked(), world.seen],
      [
        {kind: 'nothing'},
        ['picker Choose a configuration file: web', 'picker closed'],
      ],
    );
  });

  it('F-0602 6.1 (c3829-label): an image label is the file name decoded when its escapes are valid, and as written when they are not', () => {
    deepStrictEqual(
      [
        imageLabelOf('alpine%3alatest.json'),
        imageLabelOf('x%2fy@sha256%3aab.json'),
        imageLabelOf('bad%zz.json'),
      ],
      ['alpine:latest', 'x/y@sha256:ab', 'bad%zz'],
    );
  });
});
