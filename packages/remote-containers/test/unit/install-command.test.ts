import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {installUserCliCommandOf} from '../../src/cli-bin/install-command.ts';
import {installWorld, LAUNCHER, type DiskEntry} from './install-world.ts';

const FOLDER: DiskEntry = {kind: 'folder'};
const HOME_BIN = '/home/user/bin';
const LOCAL_BIN = '/home/user/.local/bin';
const SECOND_LINE =
  "Try running 'devcontainer --help'\nNote: you may need to restart your shell for PATH changes to take effect";
const COPIED_LINE = `After adding to your PATH, try running 'devcontainer --help'\nNote: you may need to restart your shell for PATH changes to take effect`;
const OFFER = {
  message: 'The devcontainer CLI needs to be in your PATH',
  buttons: ['Copy CLI Path', 'Cancel', 'Create'],
  primary: 'Create',
};

/** The dialogs of one run, as message, detail and buttons. */
function shownOf(world: ReturnType<typeof installWorld>): unknown[] {
  return world.shown.map(dialog => [
    dialog.message,
    dialog.detail,
    dialog.buttons,
    dialog.primary,
  ]);
}

/** The entries of the disk under the `cli-bin` folder the links point into. */
function underCliBin(world: ReturnType<typeof installWorld>): unknown[] {
  const cliBin = path.posix.dirname(LAUNCHER);
  return [...world.disk.entries()].filter(([entry]) =>
    entry.startsWith(`${cliBin}/`),
  );
}

/** Runs the command once over `world`. */
function run(world: ReturnType<typeof installWorld>): Promise<void> {
  return installUserCliCommandOf(world.ports)();
}

describe('the install devcontainer CLI command', () => {
  it('F-1201 AC-2, AC-3, AC-4, AC-59: the offer names the folder, Create makes the link, and the next run says it is there, each with a two-line detail', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: FOLDER},
      answers: ['Create', 'OK', 'OK'],
    });
    await run(world);
    await run(world);
    deepStrictEqual(
      [shownOf(world), world.disk.get(`${HOME_BIN}/devcontainer`)],
      [
        [
          [
            OFFER.message,
            `Create a symlink in ${HOME_BIN}?`,
            OFFER.buttons,
            'Create',
          ],
          [
            `The devcontainer CLI has been symlinked in ${HOME_BIN}`,
            SECOND_LINE,
            ['OK'],
            'OK',
          ],
          [
            `The devcontainer CLI is already symlinked in ${HOME_BIN}`,
            SECOND_LINE,
            ['OK'],
            'OK',
          ],
        ],
        {kind: 'link', target: LAUNCHER},
      ],
    );
  });

  it('F-1201 AC-5: the link deleted after the install brings the offer back', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: FOLDER},
      answers: ['Create', 'OK', 'Cancel'],
    });
    await run(world);
    world.disk.delete(`${HOME_BIN}/devcontainer`);
    await run(world);
    deepStrictEqual(
      world.shown.map(dialog => dialog.detail),
      [
        `Create a symlink in ${HOME_BIN}?`,
        SECOND_LINE,
        `Create a symlink in ${HOME_BIN}?`,
      ],
    );
  });

  it('F-1201 AC-6, AC-7, AC-27, AC-28, AC-57: with no candidate the one-line dialog offers Copy CLI Path, primary, and Cancel, and no Create', async () => {
    const world = installWorld({pathText: undefined, answers: ['Cancel']});
    await run(world);
    deepStrictEqual(shownOf(world), [
      [
        'The devcontainer CLI needs to be included your PATH',
        '',
        ['Cancel', 'Copy CLI Path'],
        'Copy CLI Path',
      ],
    ]);
  });

  it('F-1201 AC-8, AC-59: Copy CLI Path puts the cli-bin folder, not the launcher, on the clipboard, changes no file and confirms in two lines', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: FOLDER},
      answers: ['Copy CLI Path', 'OK'],
    });
    const before = [...world.disk.keys()];
    await run(world);
    deepStrictEqual(
      [world.clipboard, [...world.disk.keys()], shownOf(world).slice(1)],
      [
        ['/store/cli-bin'],
        before,
        [
          [
            'The devcontainer CLI path has been copied to the clipboard',
            COPIED_LINE,
            ['OK'],
            'OK',
          ],
        ],
      ],
    );
  });

  it('F-1201 AC-9, AC-20: Cancel and Escape end the run with no file changed and no message, and the next run shows the same offer', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: FOLDER},
      answers: ['Cancel', undefined, 'Cancel'],
    });
    await run(world);
    await run(world);
    await run(world);
    deepStrictEqual(
      [
        world.shown.length,
        new Set(world.shown.map(dialog => dialog.detail)),
        [...world.disk.keys()],
      ],
      [3, new Set([`Create a symlink in ${HOME_BIN}?`]), [LAUNCHER, HOME_BIN]],
    );
  });

  it('F-1201 AC-13: a devcontainer elsewhere on the PATH does not change the result for the candidate folder', async () => {
    const world = installWorld({
      pathText: `/opt/foreign:${HOME_BIN}`,
      entries: {
        [HOME_BIN]: FOLDER,
        '/opt/foreign': FOLDER,
        '/opt/foreign/devcontainer': {kind: 'file'},
        [`${HOME_BIN}/devcontainer`]: {kind: 'link', target: LAUNCHER},
        [LAUNCHER]: {kind: 'file'},
      },
      answers: ['OK'],
    });
    await run(world);
    deepStrictEqual(shownOf(world), [
      [
        `The devcontainer CLI is already symlinked in ${HOME_BIN}`,
        SECOND_LINE,
        ['OK'],
        'OK',
      ],
    ]);
  });

  it('F-1201 AC-13: a devcontainer elsewhere on the PATH is not taken for the install when the candidate folder has none', async () => {
    const world = installWorld({
      pathText: `/opt/foreign:${HOME_BIN}`,
      entries: {
        [HOME_BIN]: FOLDER,
        '/opt/foreign': FOLDER,
        '/opt/foreign/devcontainer': {kind: 'file'},
      },
      answers: ['Cancel'],
    });
    await run(world);
    deepStrictEqual(
      world.shown.map(dialog => dialog.detail),
      [`Create a symlink in ${HOME_BIN}?`],
    );
  });

  it('F-1201 AC-17: a file or link not made by the extension at the candidate path is reported as already symlinked and left as it is', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {
        [HOME_BIN]: FOLDER,
        [`${HOME_BIN}/devcontainer`]: {kind: 'file'},
      },
      answers: ['OK'],
    });
    await run(world);
    deepStrictEqual(
      [
        world.shown.map(dialog => dialog.message),
        world.disk.get(`${HOME_BIN}/devcontainer`),
      ],
      [
        [`The devcontainer CLI is already symlinked in ${HOME_BIN}`],
        {kind: 'file'},
      ],
    );
  });

  it('F-1201 AC-51: a dangling link is offered Create, which replaces it', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {
        [HOME_BIN]: FOLDER,
        [`${HOME_BIN}/devcontainer`]: {
          kind: 'link',
          target: '/gone/devcontainer',
        },
      },
      answers: ['Create', 'OK'],
    });
    await run(world);
    deepStrictEqual(
      [
        world.shown.map(dialog => dialog.detail)[0],
        world.shown[1]?.message,
        world.disk.get(`${HOME_BIN}/devcontainer`),
      ],
      [
        `Create a symlink in ${HOME_BIN}?`,
        `The devcontainer CLI has been symlinked in ${HOME_BIN}`,
        {kind: 'link', target: LAUNCHER},
      ],
    );
  });

  it('F-1201 AC-52: a link in the lower candidate does not count; the higher folder is offered and gets its own link', async () => {
    const world = installWorld({
      pathText: `${HOME_BIN}:${LOCAL_BIN}`,
      entries: {
        [HOME_BIN]: FOLDER,
        [LOCAL_BIN]: FOLDER,
        [`${LOCAL_BIN}/devcontainer`]: {kind: 'link', target: LAUNCHER},
        [LAUNCHER]: {kind: 'file'},
      },
      answers: ['Create', 'OK'],
    });
    await run(world);
    deepStrictEqual(
      [
        world.shown[0]?.detail,
        world.shown[1]?.message,
        world.disk.get(`${HOME_BIN}/devcontainer`),
        world.disk.get(`${LOCAL_BIN}/devcontainer`),
      ],
      [
        `Create a symlink in ${HOME_BIN}?`,
        `The devcontainer CLI has been symlinked in ${HOME_BIN}`,
        {kind: 'link', target: LAUNCHER},
        {kind: 'link', target: LAUNCHER},
      ],
    );
  });

  it('F-1201 AC-61: a name taken after the offer is looked at again: our own link is the success, another entry is reported as already there, and nothing is overwritten', async () => {
    const own = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: FOLDER},
      answers: ['Create', 'OK'],
    });
    own.onShow = [
      () =>
        own.disk.set(`${HOME_BIN}/devcontainer`, {
          kind: 'link',
          target: LAUNCHER,
        }),
      undefined,
    ];
    own.disk.set(LAUNCHER, {kind: 'file'});
    await run(own);
    const foreign = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: FOLDER},
      answers: ['Create', 'OK'],
    });
    foreign.onShow = [
      () => foreign.disk.set(`${HOME_BIN}/devcontainer`, {kind: 'file'}),
      undefined,
    ];
    await run(foreign);
    deepStrictEqual(
      [
        own.shown[1]?.message,
        foreign.shown[1]?.message,
        foreign.disk.get(`${HOME_BIN}/devcontainer`),
      ],
      [
        `The devcontainer CLI has been symlinked in ${HOME_BIN}`,
        `The devcontainer CLI is already symlinked in ${HOME_BIN}`,
        {kind: 'file'},
      ],
    );
  });

  it('F-1201 AC-23: a run while the first run’s dialog is open shows no second dialog, and the first run’s answer has one effect', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: FOLDER},
      answers: ['Create', 'OK'],
    });
    const command = installUserCliCommandOf(world.ports);
    let second: Promise<void> | undefined;
    world.onShow = [
      () => {
        second = command();
      },
      undefined,
    ];
    await command();
    await second;
    deepStrictEqual(
      [
        world.shown.length,
        [...world.disk.keys()].filter(
          entry => entry.startsWith(HOME_BIN) && entry.endsWith('devcontainer'),
        ),
      ],
      [2, [`${HOME_BIN}/devcontainer`]],
    );
  });

  it('F-1201 AC-2, AC-61: a folder the user cannot write fails Create with the file system’s own error, which the editor shows, and the next run offers again', async () => {
    const world = installWorld({
      pathText: HOME_BIN,
      entries: {[HOME_BIN]: {kind: 'folder', writable: false}},
      answers: ['Create', 'Cancel'],
    });
    let failure: unknown;
    try {
      await run(world);
    } catch (caught) {
      failure = caught;
    }
    await run(world);
    deepStrictEqual(
      [
        (failure as {code?: string}).code,
        world.shown.map(dialog => dialog.detail),
      ],
      [
        'EACCES',
        [
          `Create a symlink in ${HOME_BIN}?`,
          `Create a symlink in ${HOME_BIN}?`,
        ],
      ],
    );
  });

  it('F-1201 AC-62, AC-66: on macOS a writable /usr/local/bin on the PATH is offered when neither home folder is', async () => {
    const world = installWorld({
      platform: 'darwin',
      pathText: '/usr/local/bin',
      entries: {'/usr/local/bin': FOLDER},
      answers: ['Create', 'OK'],
    });
    await run(world);
    deepStrictEqual(
      [world.shown[0]?.detail, world.disk.get('/usr/local/bin/devcontainer')],
      ['Create a symlink in /usr/local/bin?', {kind: 'link', target: LAUNCHER}],
    );
  });

  it('F-1201 AC-12, AC-25, AC-26: on Windows the dialog names no folder, Add puts the cli-bin folder on the user path once, and the next run says it is there', async () => {
    const world = installWorld({
      platform: 'win32',
      answers: ['Add', 'OK', 'OK'],
    });
    await run(world);
    await run(world);
    deepStrictEqual(
      [shownOf(world), world.userPath.value],
      [
        [
          [
            'The devcontainer CLI needs to be added to your PATH',
            '',
            ['Add', 'Copy CLI Path', 'Cancel'],
            'Add',
          ],
          [
            'The devcontainer CLI has been added to your PATH',
            SECOND_LINE,
            ['OK'],
            'OK',
          ],
          [
            'The devcontainer CLI is already in your PATH',
            SECOND_LINE,
            ['OK'],
            'OK',
          ],
        ],
        ['/store/cli-bin'],
      ],
    );
  });

  it('F-1201 AC-8, AC-9: on Windows Copy CLI Path copies the folder and Cancel changes nothing', async () => {
    const world = installWorld({
      platform: 'win32',
      answers: ['Copy CLI Path', 'OK', 'Cancel'],
    });
    await run(world);
    await run(world);
    deepStrictEqual(
      [world.clipboard, world.userPath.value],
      [['/store/cli-bin'], []],
    );
  });

  it('F-1201 AC-29 (c211-install-cli-bin-part): the install command writes nothing under cli-bin, whichever way a run ends', async () => {
    const outcomes: unknown[] = [];
    for (const answers of [
      ['Create', 'OK', 'OK'],
      ['Copy CLI Path', 'OK'],
      ['Cancel'],
      [undefined],
    ]) {
      const world = installWorld({
        pathText: HOME_BIN,
        entries: {[HOME_BIN]: FOLDER},
        answers,
      });
      await run(world);
      await run(world);
      outcomes.push(underCliBin(world));
    }
    deepStrictEqual(outcomes, [
      [[LAUNCHER, {kind: 'file'}]],
      [[LAUNCHER, {kind: 'file'}]],
      [[LAUNCHER, {kind: 'file'}]],
      [[LAUNCHER, {kind: 'file'}]],
    ]);
  });
});
