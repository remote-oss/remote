/**
 * @fileoverview What the dotfiles rows of F-1007 share (card #5713): the repositories the run serves from one `git
 * daemon` container, the images the rows build on the run's image, and the reads of a container and of the Dev
 * Containers log once the dotfiles block has run.
 */

import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {folderOf, portsWindows} from '../windows/connected-windows.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  containersLog,
  containersLogSince,
  devContainersOf,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import type {RepositorySpec} from '../windows/broken-repository.ts';
import {
  dialogOf,
  notificationCentre,
  notifications,
} from '../windows/renderer.ts';

const execFileAsync = promisify(execFile);

/** The file the install scripts of the rows add a line to, as the run's container sees the order of the steps. */
export const ORDER_FILE = '/tmp/c1007-order';

/** The file whose number is the seconds the `slow` repository's install script sleeps; none means 180. */
export const SLEEP_FILE = '/tmp/c1007-sleep';

/** The marker the CLI writes when the dotfiles block has run, in the remote user's home. */
export const MARKER = '.devcontainer/.dotfilesMarker';

/** The user settings the rows set, removed after each row. */
const DOTFILES_SETTINGS = [
  'dotfiles.repository',
  'dotfiles.installCommand',
  'dotfiles.targetPath',
  'remote.containers.dotfiles.repository',
  'remote.containers.dotfiles.installCommand',
  'remote.containers.dotfiles.targetPath',
];

/** A shell script that appends its own name, as the step that ran, to the order file. */
function stepScript(step: string): string {
  return `#!/bin/sh\necho ${step} >> ${ORDER_FILE}\n`;
}

/** The files of the `basic` repository: an install script that says where and as whom it ran, and a dotfile. */
const BASIC_FILES = {
  'install.sh': `#!/bin/sh\necho "c1007 install in $(pwd) as $(id -un)"\necho install >> ${ORDER_FILE}\ntouch "$HOME/c1007-installed"\n`,
  '.vimrc': 'basic vimrc\n',
};

/** The name, on the daemon, of the repository that the rows name by its owner and name only. */
export const SHORTHAND_REPOSITORY = 'dotowner/dotrepo';

/** The repositories the rows clone: each is one commit of `files`, the executable ones named. */
export const REPOSITORIES: readonly RepositorySpec[] = [
  {name: 'basic', files: BASIC_FILES, executable: ['install.sh']},
  // The same files under an owner and a name, for the shorthand `<owner>/<repo>` of the repository setting.
  {name: SHORTHAND_REPOSITORY, files: BASIC_FILES, executable: ['install.sh']},
  {
    name: 'links',
    files: {
      '.aliases': 'aliases\n',
      '.vimrc': 'linked vimrc\n',
      'notes.txt': 'notes\n',
      'folder/inner.txt': 'inner\n',
    },
  },
  {
    name: 'nonexec',
    files: {'install.sh': `#!/bin/sh\necho "c1007 nonexec ran"\n`},
  },
  {
    name: 'names',
    files: {
      setup: stepScript('setup'),
      'setup.sh': stepScript('setup.sh'),
      bootstrap: stepScript('bootstrap'),
    },
    executable: ['setup', 'setup.sh', 'bootstrap'],
  },
  {
    name: 'script-only',
    files: {'script/bootstrap': stepScript('script/bootstrap')},
    executable: ['script/bootstrap'],
  },
  {name: 'empty', files: {}},
  {
    name: 'explicit',
    files: {
      'make-setup': stepScript('make-setup'),
      'install.sh': stepScript('install.sh'),
    },
    executable: ['make-setup', 'install.sh'],
  },
  {
    name: 'failing',
    files: {'install.sh': '#!/bin/sh\necho "c1007 failing install"\nexit 3\n'},
    executable: ['install.sh'],
  },
  {
    name: 'writes-gitconfig',
    files: {
      'install.sh': `#!/bin/sh\nprintf '[user]\\n\\tname = c1007-script\\n' > "$HOME/.gitconfig"\n`,
    },
    executable: ['install.sh'],
  },
  {
    name: 'second',
    files: {
      'install.sh': '#!/bin/sh\necho "c1007 second install in $(pwd)"\n',
      '.vimrc': 'second vimrc\n',
    },
    executable: ['install.sh'],
  },
  // An install script that runs for the seconds in `SLEEP_FILE` of the container (180 when it has none), with the time it
  // started and the time it ended, each in epoch seconds.
  {
    name: 'slow',
    files: {
      'install.sh': `#!/bin/sh\necho "install-start $(date +%s)" >> ${ORDER_FILE}\nsleep "$(cat ${SLEEP_FILE} 2>/dev/null || echo 180)"\necho "install-end $(date +%s)" >> ${ORDER_FILE}\n`,
    },
    executable: ['install.sh'],
  },
  {
    name: 'environment',
    files: {'install.sh': '#!/bin/sh\nenv > "$HOME/c1007-environment"\n'},
    executable: ['install.sh'],
  },
];

/** The text of `file` in the container, `undefined` when it is not there. */
export async function fileIn(
  containerId: string,
  file: string,
  user?: string,
): Promise<string | undefined> {
  return execFileAsync('docker', [
    'exec',
    ...(user === undefined ? [] : ['--user', user]),
    containerId,
    'sh',
    '-c',
    `[ -e '${file}' ] || exit 3; cat '${file}'`,
  ]).then(
    ({stdout}) => stdout,
    () => undefined,
  );
}

/** The `install` lines of the order file of `containerId`: how many times the install script ran in that container. */
export async function installsIn(containerId: string): Promise<number> {
  return ((await fileIn(containerId, ORDER_FILE)) ?? '')
    .split('\n')
    .filter(line => line === 'install').length;
}

/** Stops the container `containerId`, as the daemon's `stop` does. */
export async function stopContainer(containerId: string): Promise<void> {
  await execFileAsync('docker', ['stop', containerId]);
}

/** What the shell `script` prints in the container as `user` (the image's own when none), empty when it fails. */
export async function runIn(
  containerId: string,
  script: string,
  user?: string,
): Promise<string> {
  return execFileAsync('docker', [
    'exec',
    ...(user === undefined ? [] : ['--user', user]),
    containerId,
    'sh',
    '-c',
    script,
  ]).then(
    ({stdout}) => stdout.trim(),
    () => '',
  );
}

/**
 * The run's image with `lines` of a Dockerfile after it: the image of the launches has no `git`, so a row that needs it
 * builds its own.
 */
export async function imageWith(
  name: string,
  lines: readonly string[],
): Promise<string> {
  const imageTag = `remote-oss-c1007-${name}:${variable('HARNESS_RUN_ID')}`;
  const context = path.join(variable('HARNESS_RUN_FOLDER'), `c1007-${name}`);
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [`FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`, ...lines, ''].join('\n'),
  );
  await execFileAsync('docker', [
    'build',
    '--tag',
    imageTag,
    ...runLabelArguments(),
    context,
  ]);
  return imageTag;
}

/** The numbers after `word` on the lines of the order file that start with it, in order. */
export async function stampsOf(
  containerId: string,
  word: string,
): Promise<number[]> {
  return ((await fileIn(containerId, ORDER_FILE)) ?? '')
    .split('\n')
    .filter(line => line.startsWith(`${word} `))
    .map(line => Number(line.slice(word.length + 1)));
}

/** Waits until the order file of `containerId` holds a line that starts with `word`. */
export async function waitForLine(
  containerId: string,
  word: string,
  milliseconds: number,
): Promise<void> {
  await waitFor(
    `the order file to hold ${word}`,
    async () => (await stampsOf(containerId, word)).length > 0,
    milliseconds,
  );
}

/** The container of the window `name` opened by a row. */
async function containerOf(name: string): Promise<string> {
  const [containerId = ''] = await devContainersOf(folderOf(name));
  return containerId;
}

/** Waits until the background commands of the connection since log line `mark` have ended, and gives the log since. */
export async function endedSince(mark: number): Promise<string[]> {
  await waitFor(
    'the lifecycle commands to have ended',
    () =>
      containersLogSince(mark).some(
        line =>
          line === 'the lifecycle commands finished' ||
          line.startsWith('the lifecycle commands failed'),
      ),
    240_000,
  );
  return containersLogSince(mark);
}

/** Waits until a line of the log since `mark` holds `text`, and gives the log since. */
export async function loggedSince(
  mark: number,
  text: string,
): Promise<string[]> {
  await waitFor(
    `the log to say ${text}`,
    () => mentions(containersLogSince(mark), text),
    60_000,
  );
  return containersLogSince(mark);
}

/** The count of the lines of the Dev Containers log, to mark where a row's connection begins. */
export function logMark(): number {
  return containersLog().length;
}

/** The lines of `lines` from the clone on, as one text, for a failed row to show what the block logged. */
export function dotfilesLines(lines: readonly string[]): string {
  const start = lines.findIndex(line => line.includes('Cloning into'));
  return lines.slice(Math.max(start, 0), Math.max(start, 0) + 30).join('\n');
}

/** Whether some line of `lines` holds `text`. */
export function mentions(lines: readonly string[], text: string): boolean {
  return lines.some(line => line.includes(text));
}

/** What the window shows of the notices the block could raise: a dialog, the toasts and the notification centre. */
export async function noticesOf(window: string): Promise<unknown> {
  return {
    dialog: await dialogOf(window),
    toasts: await notifications(window),
    centre: (await notificationCentre(window)).filter(
      text => text !== 'Activating Extensions...',
    ),
  };
}

/** What `noticesOf` reads when the block raised no notice. */
export const NO_NOTICES = {dialog: undefined, toasts: [], centre: []};

/** Sets the user setting `key`, which every open window reads before the call returns. */
export async function setting(key: string, value: unknown): Promise<void> {
  await setUserSetting(key, value);
}

/** Removes the dotfiles settings the rows set. */
export async function clearSettings(): Promise<void> {
  for (const key of DOTFILES_SETTINGS) {
    await setUserSetting(key, undefined);
  }
}

/** The dev container of a row: its windows and what the block left, with the rows' common wiring. */
export interface Dotfiles {
  /** Connects a window of `name` with `configuration` over the row's own folder, and gives it with its container. */
  connected(
    name: string,
    configuration: Readonly<Record<string, unknown>>,
  ): Promise<{window: string; containerId: string; log: string[]}>;
  /** Connects a window like `connected`, and gives it as soon as it is connected, while the background commands go on. */
  opened(
    name: string,
    configuration: Readonly<Record<string, unknown>>,
  ): Promise<{window: string; containerId: string}>;
  /** Closes `window` now. */
  closeNow(window: string): Promise<void>;
}

/** The wiring of a suite: the windows a row opens, which the clean-up after it closes with their containers. */
export function dotfilesWindows(): Dotfiles {
  const {connectedWith, closeNow} = portsWindows();
  return {
    connected: async (name, configuration) => {
      const mark = logMark();
      const window = await connectedWith(name, configuration);
      const log = await endedSince(mark);
      return {window, containerId: await containerOf(name), log};
    },
    opened: async (name, configuration) => {
      const window = await connectedWith(name, configuration);
      return {window, containerId: await containerOf(name)};
    },
    closeNow,
  };
}
