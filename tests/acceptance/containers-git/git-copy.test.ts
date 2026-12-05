/**
 * @fileoverview The copy of the host's Git configuration into the container (card containers-181, F-1001): the rows
 * write the host's files into the home of the launch (`HOME` of the editor is the run's `git-home`), connect a dev
 * container, and read the remote user's `~/.gitconfig` from the container.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {folderOf, portsWindows} from '../containers-ports/ports-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  containersLogStampedSince,
  devContainersOf,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The run's dev container image with `git`, which the copy needs in the container: the image of the launches has none. */
async function imageWithGit(): Promise<string> {
  const imageTag = `remote-oss-c181-git:${variable('HARNESS_RUN_ID')}`;
  const context = path.join(variable('HARNESS_RUN_FOLDER'), 'c181-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN apk add --no-cache git openssh-client\n`,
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

/** The host's home, the one the launch gives the editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-home');
}

/** The host's main file and its XDG file. */
function hostMain(): string {
  return path.join(hostHome(), '.gitconfig');
}
function hostXdg(): string {
  return path.join(hostHome(), '.config', 'git', 'config');
}

/** Writes `text` as the host's `~/.gitconfig`. */
function writeHostConfig(text: string): void {
  mkdirSync(hostHome(), {recursive: true});
  writeFileSync(hostMain(), text);
}

/** Writes `text` as the host's XDG file. */
function writeHostXdg(text: string): void {
  mkdirSync(path.dirname(hostXdg()), {recursive: true});
  writeFileSync(hostXdg(), text);
}

/** The text of `file` in the container, `undefined` when it is not there. */
async function fileIn(
  containerId: string,
  file: string,
): Promise<string | undefined> {
  return execFileAsync('docker', [
    'exec',
    containerId,
    'sh',
    '-c',
    `[ -e ${file} ] || exit 3; cat ${file}`,
  ]).then(
    ({stdout}) => stdout,
    () => undefined,
  );
}

/**
 * Whether the Dev Containers log, after its first `mark` lines, holds an error entry that names `file`, once it does.
 * The log redacts a run of 32 or more name characters, which the run's folder can be, so `file` is the path below it.
 */
async function errorNaming(mark: number, file: string): Promise<boolean> {
  return waitFor(
    `an error entry that names ${file}`,
    () =>
      Promise.resolve(
        containersLogStampedSince(mark).some(
          line => line.includes('[error]') && line.includes(file),
        ),
      ),
    30_000,
  ).then(
    () => true,
    () => false,
  );
}

/** The container of `name`. */
async function containerOf(name: string): Promise<string> {
  const [containerId = ''] = await devContainersOf(folderOf(name));
  return containerId;
}

/** The text of `/root/.gitconfig` in the container of `name`, once it is there. */
async function copiedTo(name: string): Promise<string> {
  const containerId = await containerOf(name);
  let text = '';
  await waitFor(
    'the container to hold the copy of the host’s Git configuration',
    async () => {
      text = (await fileIn(containerId, '/root/.gitconfig')) ?? '';
      return text !== '';
    },
    60_000,
  );
  return text;
}

/** `text` with the extension's helper, whatever the connection's value of it, written as `<helper>`. */
function withHelperNamed(text: string): string {
  return text.replace(
    /helper = !'\/[^']*git-credential-[0-9a-f]+\.sh'/gu,
    'helper = <helper>',
  );
}

/** The host fixture of the rows that read the whole copy: every kind of section the criterion lists. */
const RICH_HOST = [
  '[user]\n\tname = Host User\n\temail = host@example.test\n',
  '[init]\n\tdefaultBranch = main\n',
  '[core]\n\teditor = vim\n\tautocrlf = input\n',
  '[credential]\n\thelper = store\n',
  '[credential "https://github.com"]\n\thelper = cache\n',
  '[http]\n\tsslVerify = true\n',
  '[alias]\n\tco = checkout\n',
  '[color]\n\tui = auto\n',
  '[custom]\n\tmarker = host-one\n',
  '[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n',
].join('');

/** The copy of `RICH_HOST`: no editor, and the bare credential section's helper the extension's. */
const RICH_COPY = RICH_HOST.replace('\teditor = vim\n', '').replace(
  'helper = store',
  'helper = <helper>',
);

describe('the copy of the host’s Git configuration into the container (card containers-181, F-1001)', function () {
  this.timeout(900_000);
  const {connectedWith} = portsWindows();
  let image = '';

  before(async () => {
    image = await imageWithGit();
  });

  afterEach(async () => {
    for (const file of [hostMain(), hostXdg()]) {
      try {
        chmodSync(file, 0o600);
      } catch {
        // the file is not there
      }
      rmSync(file, {force: true});
    }
    await setUserSetting(
      'dev.containers.gitCredentialHelperConfigLocation',
      undefined,
    );
  });

  it('F-1001 AC-44 (c181-core-comments): a [core] section that keeps a comment keeps its header, its comments in their order and indentation, and the other key, and only the editor line is gone', async () => {
    // The credential helper is another criterion's file change: this row keeps it out of the file it reads.
    await setUserSetting(
      'dev.containers.gitCredentialHelperConfigLocation',
      'none',
    );
    const copies: string[] = [];
    for (const [name, host] of [
      ['c181-comments', '[core]\n\t# before\n\teditor = vim\n\t; after\n'],
      [
        'c181-comments-key',
        '[core]\n\t# before\n\teditor = vim\n\t; after\n\tpager = less\n',
      ],
    ] as const) {
      writeHostConfig(host);
      await connectedWith(name, {image, remoteUser: 'root'});
      copies.push(await copiedTo(name));
    }
    deepStrictEqual(copies, [
      '[core]\n\t# before\n\t; after\n',
      '[core]\n\t# before\n\t; after\n\tpager = less\n',
    ]);
  });

  it('F-1001 AC-1 (c181-fresh): a fresh connection copies the host file with core.editor removed and the bare credential helper replaced, every other section verbatim', async () => {
    writeHostConfig(RICH_HOST);
    await connectedWith('c181-fresh', {image, remoteUser: 'root'});
    deepStrictEqual(withHelperNamed(await copiedTo('c181-fresh')), RICH_COPY);
  });

  it('F-1001 AC-7 (c181-folder-setting): dev.containers.copyGitConfig false in the folder’s settings alone is ignored, and the default copy runs', async () => {
    writeHostConfig(RICH_HOST);
    const folder = folderOf('c181-folder-setting');
    mkdirSync(path.join(folder, '.vscode'), {recursive: true});
    writeFileSync(
      path.join(folder, '.vscode', 'settings.json'),
      JSON.stringify({'dev.containers.copyGitConfig': false}),
    );
    await connectedWith('c181-folder-setting', {image, remoteUser: 'root'});
    deepStrictEqual(
      withHelperNamed(await copiedTo('c181-folder-setting')),
      RICH_COPY,
    );
  });

  it('F-1001 AC-10 (c181-no-identity): a host file with no user.name or user.email is copied as usual', async () => {
    writeHostConfig('[core]\n\teditor = vim\n[alias]\n\tco = checkout\n');
    await connectedWith('c181-no-identity', {image, remoteUser: 'root'});
    deepStrictEqual(
      withHelperNamed(await copiedTo('c181-no-identity')),
      '[alias]\n\tco = checkout\n[credential]\n\thelper = <helper>\n',
    );
  });

  it('F-1001 AC-13 (c181-two-files): with both host files the main file is transformed, the XDG file is verbatim and the helper lands in the main file; with the XDG file alone the helper lands in it and no main file is made', async () => {
    const xdgText = '[user]\n\tname = Xdg User\n[custom]\n\tmarker = xdg\n';
    writeHostConfig(RICH_HOST);
    writeHostXdg(xdgText);
    await connectedWith('c181-both', {image, remoteUser: 'root'});
    const both = [
      withHelperNamed(await copiedTo('c181-both')),
      await fileIn(await containerOf('c181-both'), '/root/.config/git/config'),
    ];
    rmSync(hostMain());
    await connectedWith('c181-xdg-only', {image, remoteUser: 'root'});
    const containerId = await containerOf('c181-xdg-only');
    let alone = '';
    await waitFor(
      'the XDG file to be copied',
      async () => {
        alone = (await fileIn(containerId, '/root/.config/git/config')) ?? '';
        return alone !== '';
      },
      60_000,
    );
    deepStrictEqual(
      [
        both,
        withHelperNamed(alone),
        await fileIn(containerId, '/root/.gitconfig'),
      ],
      [
        [RICH_COPY, xdgText],
        `${xdgText}[credential]\n\thelper = <helper>\n`,
        undefined,
      ],
    );
  });

  it('F-1001 AC-14 (c181-unreadable-main): an unreadable host ~/.gitconfig leaves the container with no global file at all, the system helper present, and an error naming the host file in the log', async () => {
    writeHostConfig(RICH_HOST);
    chmodSync(hostMain(), 0o000);
    writeHostXdg('[custom]\n\tmarker = xdg\n');
    const mark = containersLogStampedSince(0).length;
    await connectedWith('c181-unreadable-main', {image, remoteUser: 'root'});
    const containerId = await containerOf('c181-unreadable-main');
    deepStrictEqual(
      [
        await fileIn(containerId, '/root/.gitconfig'),
        await fileIn(containerId, '/root/.config/git/config'),
        (await fileIn(containerId, '/etc/gitconfig'))?.includes('helper'),
        await errorNaming(mark, '/git-home/.gitconfig'),
      ],
      [undefined, undefined, true, true],
    );
  });

  it('F-1001 AC-16 (c181-unreadable-xdg): an unreadable host XDG file leaves the main file copied byte for byte, untransformed, with the error naming the XDG file in the log', async () => {
    writeHostConfig(RICH_HOST);
    writeHostXdg('[custom]\n\tmarker = xdg\n');
    chmodSync(hostXdg(), 0o000);
    const mark = containersLogStampedSince(0).length;
    await connectedWith('c181-unreadable-xdg', {image, remoteUser: 'root'});
    const copy = await copiedTo('c181-unreadable-xdg');
    deepStrictEqual(
      [
        copy,
        await fileIn(
          await containerOf('c181-unreadable-xdg'),
          '/root/.config/git/config',
        ),
        await errorNaming(mark, '/git-home/.config/git/config'),
      ],
      [RICH_HOST, undefined, true],
    );
  });

  it('F-1001 AC-17 (c181-no-git): with both host files readable and git missing in the container, no global file of any kind is made and the connection succeeds', async () => {
    writeHostConfig(RICH_HOST);
    writeHostXdg('[custom]\n\tmarker = xdg\n');
    await connectedWith('c181-no-git', {remoteUser: 'root'});
    const containerId = await containerOf('c181-no-git');
    deepStrictEqual(
      [
        await fileIn(containerId, '/root/.gitconfig'),
        await fileIn(containerId, '/root/.config/git/config'),
      ],
      [undefined, undefined],
    );
  });
});
