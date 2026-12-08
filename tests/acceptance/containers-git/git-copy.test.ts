/**
 * @fileoverview The copy of the host's Git configuration into the container (card containers-181, F-1001): the rows
 * write the host's files into the home of the launch (`HOME` of the editor is the run's `git-home`), connect a dev
 * container, and read the remote user's `~/.gitconfig` from the container.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  folderOf,
  portsWindows,
  reloaded,
} from '../containers-ports/ports-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  dialogOf,
  notificationCentre,
  notifications,
  quickInputsSince,
  quickPickOf,
  watchQuickInput,
} from '../windows/renderer.ts';
import {
  containersLogStampedSince,
  devContainersOf,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The run's dev container image with `git`, which the copy needs in the container: the image of the launches has none. */
async function imageWithGit(
  variant: 'ssh' | 'plain' | 'user' = 'ssh',
): Promise<string> {
  const withSsh = variant !== 'plain';
  const imageTag = `remote-oss-c181-${variant}:${variable('HARNESS_RUN_ID')}`;
  const context = path.join(
    variable('HARNESS_RUN_FOLDER'),
    `c181-image-${variant}`,
  );
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN apk add --no-cache git${withSsh ? ' openssh-client' : ''}\n${variant === 'user' ? 'RUN adduser -D dev\n' : ''}`,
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

/** The host's allow-list file, where `~/.ssh/allowed_signers` of the host's configuration names it. */
function hostAllowList(): string {
  return path.join(hostHome(), '.ssh', 'allowed_signers');
}

/** Writes `text` as the host's allow-list file. */
function writeHostAllowList(text: string): void {
  mkdirSync(path.dirname(hostAllowList()), {recursive: true});
  writeFileSync(hostAllowList(), text);
}

/** The name of the extension's helper script in `text`, the one that changes with each connection. */
function helperScriptOf(text: string): string | undefined {
  return /git-credential-[0-9a-f]+\.sh/u.exec(text)?.[0];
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

/** The mode, the owner and the kind of `file` in the container, `undefined` when it is not there. */
async function statIn(
  containerId: string,
  file: string,
): Promise<string | undefined> {
  return execFileAsync('docker', [
    'exec',
    containerId,
    'stat',
    '-c',
    '%a %U %F',
    file,
  ]).then(
    ({stdout}) => stdout.trim(),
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

/** A copy that holds the extension's helper and nothing else: one `[credential]` section with one `helper` line. */
const HELPER_ONLY = '[credential]\n\thelper = <helper>\n';

/** What `script` prints when run in the container as `user`, empty when it fails. */
async function asUser(
  containerId: string,
  user: string,
  script: string,
): Promise<string> {
  return execFileAsync('docker', [
    'exec',
    '--user',
    user,
    containerId,
    'sh',
    '-c',
    script,
  ]).then(
    ({stdout}) => stdout,
    () => '',
  );
}

/** The text of `file` in the container, once it is there. */
async function waitForCopy(containerId: string, file: string): Promise<string> {
  let text = '';
  await waitFor(
    `${file} to be copied`,
    async () => {
      text = (await fileIn(containerId, file)) ?? '';
      return text !== '';
    },
    60_000,
  );
  return text;
}

/** The container of `name`. */
async function containerOf(name: string): Promise<string> {
  const [containerId = ''] = await devContainersOf(folderOf(name));
  return containerId;
}

/**
 * The text of `/root/.gitconfig` in the container of `name`, once the connection has run its copy: the first non-empty
 * file can still be the one before the extension's helper line, which the copy adds last.
 */
async function copiedTo(name: string): Promise<string> {
  await copyDone(name);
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

/** The path of the file that a `postStartCommand` writes: the copy is phase P of the connection, which runs before it. */
const STARTED = '/tmp/c181-started';

/** The configuration that has the container write `STARTED` once the connection has run its copy, or left it out. */
const AFTER_COPY = {postStartCommand: `touch ${STARTED}`};

/** Waits for the container of `name` to have run its `postStartCommand`, so that the copy has run or been left out. */
async function copyDone(name: string): Promise<void> {
  const containerId = await containerOf(name);
  await waitFor(
    'the container to have run its postStartCommand',
    async () => (await fileIn(containerId, STARTED)) !== undefined,
    120_000,
  );
}

/**
 * What the window shows that the copy could raise: a modal dialog, the toasts, the notification centre without core's own
 * progress item for the extensions' activation, and a quick input of either kind (a quick pick or an input box).
 */
async function noticesOf(window: string): Promise<unknown[]> {
  return [
    await dialogOf(window),
    await notifications(window),
    (await notificationCentre(window)).filter(
      text => text !== 'Activating Extensions...',
    ),
    await quickPickOf(window),
  ];
}

/** What `noticesOf` reads when the copy raised nothing. */
const NO_NOTICES = [undefined, [], [], undefined];

/** `text` with the extension's helper, whatever the connection's value of it, written as `<helper>`. */
function withHelperNamed(text: string): string {
  return text.replace(
    /helper = !'\/[^']*git-credential-[0-9a-f]+\.sh'/gu,
    'helper = <helper>',
  );
}

/** The host's file whose `gpg.ssh.allowedSignersFile` names the allow-list file by a path under the home. */
const SIGNERS_HOST = [
  '[user]\n\tname = Host User\n\tsigningKey = ~/.ssh/id.pub\n',
  '[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n',
  '[core]\n\teditor = vim\n',
].join('');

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
  const {connectedWith: connectWith, closeNow} = portsWindows();

  /** Connects `name` with the marker of `AFTER_COPY` in its configuration, so that a row can wait for the copy to have run. */
  function connectedWith(
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    whileConnecting?: (window: string) => Promise<void>,
  ): Promise<string> {
    return connectWith(
      name,
      {...AFTER_COPY, ...configuration},
      whileConnecting,
    );
  }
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
    rmSync(path.join(hostHome(), 'real-gitconfig'), {force: true});
    rmSync(path.dirname(hostAllowList()), {recursive: true, force: true});
    for (const setting of [
      'dev.containers.gitCredentialHelperConfigLocation',
      'dev.containers.copyGitConfig',
      'remote.containers.copyGitConfig',
    ]) {
      await setUserSetting(setting, undefined);
    }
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
    await copyDone('c181-xdg-only');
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
    await connectedWith('c181-unreadable-main', {
      image,
      remoteUser: 'root',
      ...AFTER_COPY,
    });
    const containerId = await containerOf('c181-unreadable-main');
    // The copy, which logs the error, runs before the container's postStartCommand: read the files only after both.
    const errored = await errorNaming(mark, '/git-home/.gitconfig');
    await copyDone('c181-unreadable-main');
    deepStrictEqual(
      [
        await fileIn(containerId, '/root/.gitconfig'),
        await fileIn(containerId, '/root/.config/git/config'),
        (await fileIn(containerId, '/etc/gitconfig'))?.includes('helper'),
        errored,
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
    await connectedWith('c181-no-git', {remoteUser: 'root', ...AFTER_COPY});
    const containerId = await containerOf('c181-no-git');
    // The copy is phase P, which runs before the container's postStartCommand: the marker proves it has run or been left out.
    await copyDone('c181-no-git');
    deepStrictEqual(
      [
        await fileIn(containerId, '/root/.gitconfig'),
        await fileIn(containerId, '/root/.config/git/config'),
      ],
      [undefined, undefined],
    );
  });

  it('F-1001 AC-5 (c181-copy-off): copyGitConfig false in the user settings copies nothing and gives the helper-only file, mode 644 and the remote user’s, with no XDG file and no allow-list file made though the host has both, and no notification, dialog or quick input', async () => {
    writeHostConfig(
      `${RICH_HOST}[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n`,
    );
    writeHostXdg('[custom]\n\tmarker = xdg\n');
    mkdirSync(path.join(hostHome(), '.ssh'), {recursive: true});
    writeFileSync(
      path.join(hostHome(), '.ssh', 'allowed_signers'),
      'host@example.test ssh-ed25519 AAAA\n',
    );
    await setUserSetting('dev.containers.copyGitConfig', false);
    const window = await connectedWith('c181-copy-off', {
      image,
      remoteUser: 'root',
    });
    await copyDone('c181-copy-off');
    const containerId = await containerOf('c181-copy-off');
    const copy = await copiedTo('c181-copy-off');
    deepStrictEqual(
      [
        withHelperNamed(copy),
        await statIn(containerId, '/root/.gitconfig'),
        await fileIn(containerId, '/root/.config/git/config'),
        await fileIn(containerId, '/root/.ssh/allowed_signers'),
        await noticesOf(window),
      ],
      [HELPER_ONLY, '644 root regular file', undefined, undefined, NO_NOTICES],
    );
  });

  it('F-1001 AC-6 (c181-copy-off-deprecated): only the deprecated remote.containers.copyGitConfig false gives the same helper-only file', async () => {
    writeHostConfig(RICH_HOST);
    await setUserSetting('remote.containers.copyGitConfig', false);
    await connectedWith('c181-copy-off-old', {image, remoteUser: 'root'});
    deepStrictEqual(
      withHelperNamed(await copiedTo('c181-copy-off-old')),
      HELPER_ONLY,
    );
  });

  it('F-1001 AC-9 (c181-no-host-file): a host with no ~/.gitconfig at all gives the helper-only file of AC-5, mode 644 and the remote user’s, and no dialog, toast, notification or quick input appears, nor has one been shown since the connect began', async () => {
    let mark = 0;
    const window = await connectedWith(
      'c181-no-host-file',
      {image, remoteUser: 'root'},
      async opened => {
        mark = await watchQuickInput(opened);
      },
    );
    await copyDone('c181-no-host-file');
    const copy = withHelperNamed(await copiedTo('c181-no-host-file'));
    deepStrictEqual(
      [
        copy,
        await statIn(
          await containerOf('c181-no-host-file'),
          '/root/.gitconfig',
        ),
        await noticesOf(window),
        await quickInputsSince(window, mark),
      ],
      [HELPER_ONLY, '644 root regular file', NO_NOTICES, []],
    );
  });

  it('F-1001 AC-28 (c181-helper-none): with the helper location none, the copy is the host file with only core.editor removed, the host’s own helper kept, and no system file', async () => {
    writeHostConfig(RICH_HOST);
    await setUserSetting(
      'dev.containers.gitCredentialHelperConfigLocation',
      'none',
    );
    await connectedWith('c181-helper-none', {image, remoteUser: 'root'});
    const copy = await copiedTo('c181-helper-none');
    deepStrictEqual(
      [
        copy,
        await fileIn(await containerOf('c181-helper-none'), '/etc/gitconfig'),
      ],
      [RICH_HOST.replace('\teditor = vim\n', ''), undefined],
    );
  });

  it('F-1001 AC-29 (c181-helper-system): with the helper location system, the copy keeps the host’s own helper and the extension’s helper is in the root-owned /etc/gitconfig', async () => {
    writeHostConfig(RICH_HOST);
    await setUserSetting(
      'dev.containers.gitCredentialHelperConfigLocation',
      'system',
    );
    await connectedWith('c181-helper-system', {image, remoteUser: 'root'});
    const copy = await copiedTo('c181-helper-system');
    const containerId = await containerOf('c181-helper-system');
    deepStrictEqual(
      [
        copy,
        withHelperNamed((await fileIn(containerId, '/etc/gitconfig')) ?? ''),
        (await statIn(containerId, '/etc/gitconfig'))?.split(' ')[1],
      ],
      [RICH_HOST.replace('\teditor = vim\n', ''), HELPER_ONLY, 'root'],
    );
  });

  it('F-1001 AC-30 (c181-copy-off-location): with copyGitConfig false and the location system no .gitconfig and no /root/.config/git is made but /etc/gitconfig is; with none neither is; no notification, dialog or quick input appears, each read once the container has run its postStartCommand', async () => {
    writeHostConfig(RICH_HOST);
    await setUserSetting('dev.containers.copyGitConfig', false);
    const seen: unknown[] = [];
    for (const location of ['system', 'none']) {
      await setUserSetting(
        'dev.containers.gitCredentialHelperConfigLocation',
        location,
      );
      const name = `c181-off-${location}`;
      const window = await connectedWith(name, {
        image,
        remoteUser: 'root',
      });
      await copyDone(name);
      const containerId = await containerOf(name);
      seen.push([
        await fileIn(containerId, '/root/.gitconfig'),
        await statIn(containerId, '/root/.config/git'),
        await fileIn(containerId, '/root/.config/git/config'),
        (await fileIn(containerId, '/etc/gitconfig')) !== undefined,
        await noticesOf(window),
      ]);
      // The next setting is read by every open window: this one is closed first.
      await closeNow(window);
    }
    deepStrictEqual(seen, [
      [undefined, undefined, undefined, true, NO_NOTICES],
      [undefined, undefined, undefined, false, NO_NOTICES],
    ]);
  });

  it('F-1001 AC-31 (c181-core-only-editor): a [core] section that held only editor is dropped with its header; the path-shaped keys of a second file stay verbatim; a mode 600 host file gives a mode 644 file of the remote user', async () => {
    await setUserSetting(
      'dev.containers.gitCredentialHelperConfigLocation',
      'none',
    );
    const second = [
      '[core]\n\teditor = vim\n\tpager = less\n\texcludesFile = ~/.ignore\n\thooksPath = /hooks\n',
      '[sequence]\n\teditor = vim\n',
      '[gpg]\n\tprogram = /usr/bin/gpg\n',
      '[commit]\n\ttemplate = ~/message\n',
      '[safe]\n\tdirectory = /work\n',
      '[http]\n\tsslCAInfo = /ca.pem\n',
    ].join('');
    const seen: unknown[] = [];
    for (const [name, host] of [
      [
        'c181-only-editor',
        '[user]\n\tname = Host User\n[core]\n\teditor = vim\n',
      ],
      ['c181-path-keys', second],
    ] as const) {
      writeHostConfig(host);
      chmodSync(hostMain(), 0o600);
      await connectedWith(name, {image, remoteUser: 'root'});
      const copy = await copiedTo(name);
      seen.push([
        copy,
        await statIn(await containerOf(name), '/root/.gitconfig'),
      ]);
    }
    deepStrictEqual(seen, [
      ['[user]\n\tname = Host User\n', '644 root regular file'],
      [
        second.replace('\teditor = vim\n\tpager', '\tpager'),
        '644 root regular file',
      ],
    ]);
  });

  it('F-1001 AC-37 (c181-host-link): a host ~/.gitconfig that is a link is followed: a readable target is copied as a regular file, a dangling link is no host file (the helper-only file, mode 644 and the remote user’s, and no error entry), and an unreadable target is read as an unreadable file whose error is logged and beside which a readable XDG file is not copied; no dialog, notification or quick input in any of the three', async () => {
    const target = path.join(hostHome(), 'real-gitconfig');
    mkdirSync(hostHome(), {recursive: true});
    symlinkSync('real-gitconfig', hostMain());
    writeFileSync(target, RICH_HOST, {mode: 0o600});
    const readWindow = await connectedWith('c181-link-read', {
      image,
      remoteUser: 'root',
    });
    await copyDone('c181-link-read');
    const read = [
      withHelperNamed(await copiedTo('c181-link-read')),
      await statIn(await containerOf('c181-link-read'), '/root/.gitconfig'),
      await noticesOf(readWindow),
    ];
    rmSync(target);
    const mark = containersLogStampedSince(0).length;
    const danglingWindow = await connectedWith('c181-link-dangling', {
      image,
      remoteUser: 'root',
    });
    await copyDone('c181-link-dangling');
    const dangling = [
      withHelperNamed(await copiedTo('c181-link-dangling')),
      await statIn(await containerOf('c181-link-dangling'), '/root/.gitconfig'),
      await noticesOf(danglingWindow),
    ];
    const quiet = !containersLogStampedSince(mark).some(
      line => line.includes('[error]') && line.includes('/git-home/.gitconfig'),
    );
    writeFileSync(target, RICH_HOST, {mode: 0o000});
    writeHostXdg('[custom]\n\tmarker = xdg\n');
    const second = containersLogStampedSince(0).length;
    const unreadableWindow = await connectedWith('c181-link-unreadable', {
      image,
      remoteUser: 'root',
    });
    const errored = await errorNaming(second, '/git-home/.gitconfig');
    await copyDone('c181-link-unreadable');
    const containerId = await containerOf('c181-link-unreadable');
    deepStrictEqual(
      [
        read,
        dangling,
        quiet,
        errored,
        await fileIn(containerId, '/root/.gitconfig'),
        await fileIn(containerId, '/root/.config/git/config'),
        await noticesOf(unreadableWindow),
      ],
      [
        [RICH_COPY, '644 root regular file', NO_NOTICES],
        [HELPER_ONLY, '644 root regular file', NO_NOTICES],
        true,
        true,
        undefined,
        undefined,
        NO_NOTICES,
      ],
    );
  });

  it('F-1001 AC-22 (c181-allow-list): the allow-list file the host names is copied byte for byte, the key reads the in-container path, and the path-shaped control key stays verbatim', async () => {
    await setUserSetting(
      'dev.containers.gitCredentialHelperConfigLocation',
      'none',
    );
    writeHostConfig(SIGNERS_HOST);
    writeHostAllowList('ssh-ed25519 AAAAhostone host@example.test\n');
    await connectedWith('c181-allow-list', {image, remoteUser: 'root'});
    const copy = await copiedTo('c181-allow-list');
    const containerId = await containerOf('c181-allow-list');
    deepStrictEqual(
      [
        copy,
        await fileIn(containerId, '/root/.ssh/allowed_signers'),
        await statIn(containerId, '/root/.ssh/allowed_signers'),
      ],
      [
        '[user]\n\tname = Host User\n\tsigningKey = ~/.ssh/id.pub\n[gpg "ssh"]\n\tallowedSignersFile = /root/.ssh/allowed_signers\n',
        'ssh-ed25519 AAAAhostone host@example.test\n',
        '644 root regular file',
      ],
    );
  });

  it('F-1001 AC-32 (c181-allow-list-root): for root with no /root/.ssh the folder is made mode 755 and root’s, holding the allow-list file mode 644, and the key reads /root/.ssh/allowed_signers', async () => {
    writeHostConfig(SIGNERS_HOST);
    writeHostAllowList('ssh-ed25519 AAAAhostone host@example.test\n');
    await connectedWith('c181-allow-list-root', {image, remoteUser: 'root'});
    const copy = await copiedTo('c181-allow-list-root');
    const containerId = await containerOf('c181-allow-list-root');
    await waitFor(
      'the allow-list file',
      async () =>
        (await fileIn(containerId, '/root/.ssh/allowed_signers')) !== undefined,
      60_000,
    );
    deepStrictEqual(
      [
        await statIn(containerId, '/root/.ssh'),
        await statIn(containerId, '/root/.ssh/allowed_signers'),
        withHelperNamed(copy),
      ],
      [
        '755 root directory',
        '644 root regular file',
        '[user]\n\tname = Host User\n\tsigningKey = ~/.ssh/id.pub\n[gpg "ssh"]\n\tallowedSignersFile = /root/.ssh/allowed_signers\n[credential]\n\thelper = <helper>\n',
      ],
    );
  });

  it('F-1001 AC-33 (c181-allow-list-missing): an allow-list file the host does not have copies nothing and makes no .ssh, the rest of the copy is normal, and no dialog, notification or quick input appears', async () => {
    writeHostConfig(SIGNERS_HOST);
    const window = await connectedWith('c181-allow-list-missing', {
      image,
      remoteUser: 'root',
    });
    const copy = await copiedTo('c181-allow-list-missing');
    deepStrictEqual(
      [
        withHelperNamed(copy),
        await statIn(
          await containerOf('c181-allow-list-missing'),
          '/root/.ssh',
        ),
        await noticesOf(window),
      ],
      [
        '[user]\n\tname = Host User\n\tsigningKey = ~/.ssh/id.pub\n[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n[credential]\n\thelper = <helper>\n',
        undefined,
        NO_NOTICES,
      ],
    );
  });

  it('F-1001 AC-24 (c181-allow-list-no-ssh): an image with git and no ssh client gets the main copy and never the allow-list file, the key staying raw', async () => {
    writeHostConfig(SIGNERS_HOST);
    writeHostAllowList('ssh-ed25519 AAAAhostone host@example.test\n');
    await connectedWith('c181-allow-list-no-ssh', {
      image: await imageWithGit('plain'),
      remoteUser: 'root',
    });
    const copy = await copiedTo('c181-allow-list-no-ssh');
    deepStrictEqual(
      [
        withHelperNamed(copy),
        await statIn(await containerOf('c181-allow-list-no-ssh'), '/root/.ssh'),
      ],
      [
        '[user]\n\tname = Host User\n\tsigningKey = ~/.ssh/id.pub\n[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n[credential]\n\thelper = <helper>\n',
        undefined,
      ],
    );
  });

  it('F-1001 AC-34 (c181-allow-list-xdg): a key set only in the host XDG file is forwarded only when the host has no ~/.gitconfig', async () => {
    const xdgText =
      '[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n';
    writeHostXdg(xdgText);
    writeHostAllowList('ssh-ed25519 AAAAhostone host@example.test\n');
    writeHostConfig('[user]\n\tname = Host User\n');
    await connectedWith('c181-xdg-key-main', {image, remoteUser: 'root'});
    await copiedTo('c181-xdg-key-main');
    const withMain = await containerOf('c181-xdg-key-main');
    const kept = [
      await fileIn(withMain, '/root/.ssh/allowed_signers'),
      await fileIn(withMain, '/root/.config/git/config'),
    ];
    rmSync(hostMain());
    await connectedWith('c181-xdg-key-alone', {image, remoteUser: 'root'});
    const alone = await containerOf('c181-xdg-key-alone');
    await waitFor(
      'the allow-list file',
      async () =>
        (await fileIn(alone, '/root/.ssh/allowed_signers')) !== undefined,
      60_000,
    );
    deepStrictEqual(
      [
        kept,
        await fileIn(alone, '/root/.ssh/allowed_signers'),
        withHelperNamed(
          (await fileIn(alone, '/root/.config/git/config')) ?? '',
        ),
      ],
      [
        [undefined, xdgText],
        'ssh-ed25519 AAAAhostone host@example.test\n',
        '[gpg "ssh"]\n\tallowedSignersFile = /root/.ssh/allowed_signers\n[credential]\n\thelper = <helper>\n',
      ],
    );
  });

  it('F-1001 AC-23 (c181-allow-list-reconnect): a later connection that finds the files leaves the allow-list file and the key as they were, and only the helper changes', async () => {
    writeHostConfig(SIGNERS_HOST);
    writeHostAllowList('ssh-ed25519 AAAAhostone host@example.test\n');
    const window = await connectedWith('c181-allow-list-again', {
      image,
      remoteUser: 'root',
    });
    const before = await copiedTo('c181-allow-list-again');
    const containerId = await containerOf('c181-allow-list-again');
    writeHostAllowList('ssh-ed25519 AAAAhosttwo host@example.test\n');
    await reloaded(window);
    let after = '';
    await waitFor(
      'the helper of the new connection',
      async () => {
        after = (await fileIn(containerId, '/root/.gitconfig')) ?? '';
        return (
          helperScriptOf(after) !== undefined &&
          helperScriptOf(after) !== helperScriptOf(before)
        );
      },
      120_000,
    );
    deepStrictEqual(
      [
        withHelperNamed(after),
        await fileIn(containerId, '/root/.ssh/allowed_signers'),
      ],
      [withHelperNamed(before), 'ssh-ed25519 AAAAhostone host@example.test\n'],
    );
  });

  it('F-1001 AC-36 (c181-allow-list-edited): a copied gitconfig file with an allow-list file already there leaves that file as the user edited it, and the key is not rewritten', async () => {
    writeHostConfig(SIGNERS_HOST);
    writeHostAllowList('ssh-ed25519 AAAAhostone host@example.test\n');
    const window = await connectedWith('c181-allow-list-edited', {
      image,
      remoteUser: 'root',
    });
    const before = await copiedTo('c181-allow-list-edited');
    const containerId = await containerOf('c181-allow-list-edited');
    await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      "printf 'edited\\n' > /root/.ssh/allowed_signers; rm /root/.gitconfig",
    ]);
    await reloaded(window);
    let copy = '';
    await waitFor(
      'the helper of the new connection',
      async () => {
        copy = (await fileIn(containerId, '/root/.gitconfig')) ?? '';
        return (
          helperScriptOf(copy) !== undefined &&
          helperScriptOf(copy) !== helperScriptOf(before)
        );
      },
      120_000,
    );
    deepStrictEqual(
      [
        withHelperNamed(copy),
        await fileIn(containerId, '/root/.ssh/allowed_signers'),
      ],
      [
        '[user]\n\tname = Host User\n\tsigningKey = ~/.ssh/id.pub\n[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n[credential]\n\thelper = <helper>\n',
        'edited\n',
      ],
    );
  });

  it('F-1001 AC-36 (c181-allow-list-kept): a container that keeps its own gitconfig file, with a key the user set, copies nothing on a later connection: no allow-list file is made and the key stays', async () => {
    writeHostConfig(SIGNERS_HOST);
    writeHostAllowList('ssh-ed25519 AAAAhostone host@example.test\n');
    const window = await connectedWith('c181-allow-list-kept', {
      image,
      remoteUser: 'root',
    });
    const before = await copiedTo('c181-allow-list-kept');
    const containerId = await containerOf('c181-allow-list-kept');
    await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      'git config --global gpg.ssh.allowedSignersFile /root/own-signers; rm /root/.ssh/allowed_signers',
    ]);
    writeHostAllowList('ssh-ed25519 AAAAhosttwo host@example.test\n');
    await reloaded(window);
    let after = '';
    await waitFor(
      'the helper of the new connection',
      async () => {
        after = (await fileIn(containerId, '/root/.gitconfig')) ?? '';
        return (
          helperScriptOf(after) !== undefined &&
          helperScriptOf(after) !== helperScriptOf(before)
        );
      },
      120_000,
    );
    await copyDone('c181-allow-list-kept');
    deepStrictEqual(
      [
        withHelperNamed(after),
        await fileIn(containerId, '/root/.ssh/allowed_signers'),
        await statIn(containerId, '/root/.ssh'),
      ],
      [
        '[user]\n\tname = Host User\n\tsigningKey = ~/.ssh/id.pub\n[gpg "ssh"]\n\tallowedSignersFile = /root/own-signers\n[credential]\n\thelper = <helper>\n',
        undefined,
        '755 root directory',
      ],
    );
  });

  it('F-1001 AC-41 (c181-allow-list-unwritable): an allow-list file outside the host home whose mirrored folder the remote user cannot create in is not copied, and the rest of the copy is normal', async () => {
    const signers = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c181-signers',
      'allowed_signers',
    );
    mkdirSync(path.dirname(signers), {recursive: true});
    writeFileSync(signers, 'ssh-ed25519 AAAAhostone host@example.test\n');
    writeHostConfig(
      `[user]\n\tname = Host User\n[gpg "ssh"]\n\tallowedSignersFile = ${signers}\n[core]\n\teditor = vim\n`,
    );
    const mark = containersLogStampedSince(0).length;
    await connectedWith('c181-unwritable', {
      image: await imageWithGit('user'),
      remoteUser: 'dev',
    });
    const containerId = await containerOf('c181-unwritable');
    const copy = await waitForCopy(containerId, '/home/dev/.gitconfig');
    deepStrictEqual(
      [
        // The mirror is /home/c181-signers: the precondition is that dev cannot make it.
        await asUser(containerId, 'dev', 'test ! -w /home && echo yes'),
        withHelperNamed(copy),
        await statIn(containerId, '/home/c181-signers'),
        containersLogStampedSince(mark)
          .filter(line => line.includes('the allow-list file was not copied'))
          .map(line => line.replace(/^\S+\s+/u, '')),
      ],
      [
        'yes\n',
        `[user]\n\tname = Host User\n[gpg "ssh"]\n\tallowedSignersFile = ${signers}\n[credential]\n\thelper = <helper>\n`,
        undefined,
        [
          '[info] the allow-list file was not copied: /home/c181-signers is not writable',
        ],
      ],
    );
    rmSync(path.dirname(signers), {recursive: true, force: true});
  });
});
