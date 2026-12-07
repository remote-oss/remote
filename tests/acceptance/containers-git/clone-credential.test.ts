/**
 * @fileoverview The credential of a clone in a volume (card #4663, F-1002 AC-9 and #4661): an HTTPS repository that
 * asks for an account, whose credential is only in the host's Git credential helper, is cloned by "Clone Repository in
 * Container Volume..." without a prompt. The host's home is the run's `git-home` (the launch's `HOME`), where the rows
 * write the host's Git files; the repository is served by a container of the run, whose certificate authority the
 * editor's own `git` trusts through the launch's `GIT_SSL_CAINFO` and the bootstrap container through its store.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  clonedVolumes,
  dockerLines,
  removeClone,
  startClone,
} from '../containers-volume/volume-clones.ts';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  readUserSettings,
  restoreUserSettings,
  runLabelArguments,
  userSettings,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  quickInputsSince,
  quickPickOf,
  waitForDialog,
  watchQuickInput,
} from '../windows/renderer.ts';
import {
  PASSWORD,
  startHttpsRepository,
  USER,
  type HttpsRepository,
} from './https-repository.ts';

const execFileAsync = promisify(execFile);

/** The folder the clone of `private.git` opens as. */
const FOLDER = 'private';

/** The host's home, the one the launch gives the editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-home');
}

/** The file the launch's `GIT_SSL_CAINFO` names: the authority of the run's HTTPS repository. */
function authorityFile(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-ca.pem');
}

/** The tag the product gives the bootstrap image it builds from its own Dockerfile. */
const BUILT_IN_IMAGE = 'vsc-volume-bootstrap:latest';

/** Whether the engine has the image `reference`. */
async function hasImage(reference: string): Promise<boolean> {
  return (await dockerLines('images', '--quiet', reference)).length > 0;
}

/**
 * The bootstrap image of the rows, which takes the custom image's path (F-0704): the product's own image, built by the
 * product from its Dockerfile, plus only the run's authority and `update-ca-certificates`, so that TLS verification
 * stays on and only the trust store differs (athena's conditions on #2088, 2026-12-05).
 */
async function bootstrapImageWithAuthority(authority: string): Promise<string> {
  const imageTag = `vsc-volume-bootstrap-run-ca:${variable('HARNESS_RUN_ID')}`;
  const context = path.join(variable('HARNESS_RUN_FOLDER'), 'c4663-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(path.join(context, 'run-ca.crt'), authority);
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${BUILT_IN_IMAGE}`,
      'COPY run-ca.crt /usr/local/share/ca-certificates/run-ca.crt',
      'RUN update-ca-certificates',
      '',
    ].join('\n'),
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

/** What a clone made and showed, as {@link cloned} reads it. */
interface ClonedWith {
  remoteName: string | null;
  volumes: number;
  prompts: string[];
  extensionHelpers: string[];
  helperNotEnabledLogged: boolean;
}

/** The expected reading of a clone that shows nothing and leaves no helper of the extension in its container. */
const CLEAN: ClonedWith = {
  remoteName: 'dev-container',
  volumes: 1,
  prompts: [],
  extensionHelpers: [],
  helperNotEnabledLogged: true,
};

/** The extension's own helper script, the one that changes with each connection. */
const HELPER_SCRIPT = /git-credential-[0-9a-f]+\.sh/u;

/** What the extension logs when the helper location is `none` (F-1002 §6.4 step 6). */
const HELPER_NOT_ENABLED = 'the Git credential helper is not enabled';

/** How long the new window is read after the connect, for a prompt of its own Git to show. */
const SETTLE_MILLISECONDS = 10_000;

/**
 * Reads window `name` over and over, until its `stop`, and gives what it showed to ask the user: the dialogs, and the
 * quick inputs that became visible after `mark` of them, and the one open now unless its placeholder is `ignored` (the
 * widget stays visible from one quick input to the next, so a second input is not a new visibility in the record; a page
 * that reloads loses its record, so each read keeps what the one before saw, and starts again from the top of a shorter
 * record).
 */
function watchPrompts(
  name: string,
  mark: number,
  ignored: string,
): {stop(): Promise<string[]>} {
  const seen = new Set<string>();
  const state = {running: true, from: mark};
  const reading = (async () => {
    while (state.running) {
      const count = await watchQuickInput(name).catch(() => undefined);
      if (count !== undefined) {
        if (count < state.from) {
          state.from = 0;
        }
        for (const input of await quickInputsSince(name, state.from).catch(
          () => [],
        )) {
          seen.add(`quick input: ${input}`);
        }
      }
      const open = await quickPickOf(name).catch(() => undefined);
      if (open !== undefined && open.placeholder !== ignored) {
        seen.add(`quick input: ${open.placeholder}`);
      }
      const dialog = await dialogOf(name).catch(() => undefined);
      if (dialog !== undefined) {
        seen.add(`dialog: ${dialog.message}`);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  })();
  return {
    async stop() {
      state.running = false;
      await reading;
      return [...seen];
    },
  };
}

describe('the credential of a clone in a volume (card #4663, F-1002 AC-9)', function () {
  this.timeout(1_200_000);
  let repository: HttpsRepository | undefined;
  let image = '';
  let settingsBefore: string | undefined;
  let typedSource: string | undefined;

  before(async () => {
    repository = await startHttpsRepository(authorityFile(), certificate => {
      writeFileSync(authorityFile(), certificate);
    });
    await makeBuiltInImage(repository);
    image = await bootstrapImageWithAuthority(repository.authority);
  });

  after(async () => {
    await repository?.stop();
    rmSync(authorityFile(), {force: true});
    if (image !== '') {
      await execFileAsync('docker', ['rmi', '--force', image]);
    }
  });

  afterEach(async () => {
    restoreUserSettings(settingsBefore);
    rmSync(path.join(hostHome(), '.gitconfig'), {force: true});
    rmSync(path.join(hostHome(), '.git-credentials'), {force: true});
    rmSync(path.join(hostHome(), 'credential-fixture'), {force: true});
    if (typedSource !== undefined) {
      await removeClone(typedSource);
      typedSource = undefined;
    }
  });

  /**
   * The program helper the rows name: it answers `get` for the repository's host with the account, and nothing else;
   * with `requiredPath` it answers only a request that carries that `path`.
   */
  function writeProgramHelper(requiredPath?: string): string {
    const source = repository;
    if (source === undefined) {
      throw new Error('the repository is not served');
    }
    const file = path.join(hostHome(), 'credential-fixture');
    mkdirSync(hostHome(), {recursive: true});
    writeFileSync(
      file,
      `${[
        '#!/bin/sh',
        '[ "$1" = get ] || exit 0',
        'while IFS= read -r line; do',
        '  case "$line" in',
        '    host=*) host=${line#host=} ;;',
        '    path=*) path=${line#path=} ;;',
        '  esac',
        'done',
        `[ "$host" = ${source.hostAndPort} ] || exit 0`,
        ...(requiredPath === undefined
          ? []
          : [`[ "$path" = ${requiredPath} ] || exit 0`]),
        `printf 'username=%s\\npassword=%s\\n' ${USER} ${PASSWORD}`,
      ].join('\n')}\n`,
    );
    chmodSync(file, 0o755);
    return file;
  }

  /** Writes the host's `~/.gitconfig`, and the stored account of the repository with `password` when there is one. */
  function writeHostFiles(gitconfig: string, password?: string): void {
    const source = repository;
    if (source === undefined) {
      throw new Error('the repository is not served');
    }
    mkdirSync(hostHome(), {recursive: true});
    writeFileSync(path.join(hostHome(), '.gitconfig'), gitconfig);
    if (password !== undefined) {
      writeFileSync(
        path.join(hostHome(), '.git-credentials'),
        `https://${USER}:${password}@${source.hostAndPort}\n`,
      );
    }
  }

  /**
   * Has the product build its bootstrap image, when the engine has none: a clone of the run's repository with the
   * built-in image passes the host's access check, with the account in the host's store, and builds the image, and its
   * bootstrap Git then fails on the repository's unknown authority, which the row reads as the clone's end.
   */
  async function makeBuiltInImage(source: HttpsRepository): Promise<void> {
    if (await hasImage(BUILT_IN_IMAGE)) {
      return;
    }
    writeHostFiles('[credential]\n\thelper = store\n', PASSWORD);
    await startClone(source.url);
    await waitFor(
      'the product to build its bootstrap image',
      () => hasImage(BUILT_IN_IMAGE),
      900_000,
    );
    await waitForDialog(FOLDER, 300_000);
    await answerDialog(FOLDER, 'Close Remote');
    await removeClone(source.url);
    rmSync(path.join(hostHome(), '.gitconfig'), {force: true});
    rmSync(path.join(hostHome(), '.git-credentials'), {force: true});
  }

  /**
   * Clones the repository with the run's bootstrap image and the helper location `none`, and what the clone made and
   * showed: the prompts (every quick input after the accepted pick and every dialog, in the command's window until the
   * connect and in the new window after it), and the credential helpers of the extension in the final container.
   */
  async function cloned(typed?: string): Promise<ClonedWith> {
    if (repository === undefined) {
      throw new Error('the repository is not served');
    }
    const source = typed ?? repository.url;
    typedSource = source;
    settingsBefore = readUserSettings();
    await userSettings({
      'dev.containers.bootstrapImage': image,
      'dev.containers.gitCredentialHelperConfigLocation': 'none',
    });
    const logMark = containersLog().length;
    const {
      window: local,
      quickInputsMark,
      pickPlaceholder,
    } = await startClone(source);
    const readingLocal = watchPrompts(local, quickInputsMark, pickPlaceholder);
    const readingFolder = watchPrompts(FOLDER, 0, '');
    async function stopReading(): Promise<string[]> {
      return [...(await readingLocal.stop()), ...(await readingFolder.stop())];
    }
    try {
      await connectedToContainer(FOLDER, 300_000);
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
    } catch (failure) {
      await stopReading();
      throw failure;
    }
    const prompts = await stopReading();
    const [containerId = ''] = await dockerLines(
      'ps',
      '--quiet',
      '--filter',
      `label=vsch.local.repository=${source}`,
    );
    const {stdout: configured} = await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      'cat /etc/gitconfig /root/.gitconfig /home/*/.gitconfig 2>/dev/null; true',
    ]);
    const shown = {
      remoteName: (await windowState(FOLDER)).remoteName,
      volumes: (await clonedVolumes(source)).length,
      prompts,
      extensionHelpers: configured
        .split('\n')
        .filter(line => HELPER_SCRIPT.test(line)),
      helperNotEnabledLogged: containersLogSince(logMark).some(line =>
        line.includes(HELPER_NOT_ENABLED),
      ),
    };
    await closeWindow(FOLDER);
    return shown;
  }

  it('F-1002 AC-9 (c2088-ac9-host-helper): an HTTPS repository whose account is only in the host’s credential store is cloned in a volume without a prompt, with the helper location none and a bootstrap image of our tools plus the run’s authority', async () => {
    writeHostFiles('[credential]\n\thelper = store\n', PASSWORD);
    deepStrictEqual(await cloned(), CLEAN);
  });

  it('#4661 (c4661-reset-program-helper): a host configuration that resets the helper list and then names a program helper answers the clone with the program’s account, not the store’s wrong one', async () => {
    writeHostFiles(
      `[credential]\n\thelper = store\n\thelper =\n\thelper = ${writeProgramHelper()}\n`,
      'wrong-password',
    );
    deepStrictEqual(await cloned(), CLEAN);
  });

  it('#4661 (c4661-http-path-helper): a host configuration with useHttpPath for the repository’s address and a helper that answers only for the full path clones in a volume, because the staged configuration makes the bootstrap’s Git send the path', async () => {
    const address = repository?.url.split('/').slice(0, 3).join('/') ?? '';
    writeHostFiles(
      `[credential "${address}"]\n\tuseHttpPath = true\n[credential]\n\thelper = ${writeProgramHelper('private.git')}\n`,
    );
    deepStrictEqual(await cloned(), CLEAN);
  });

  it('#4661 (c4661-insteadof-clone): a host url.<base>.insteadOf turns the source’s scp-style address into the served HTTPS one, so the clone in a volume goes over it with the account from the host’s store', async () => {
    const hostAndPort = repository?.hostAndPort ?? '';
    const host = hostAndPort.split(':')[0] ?? '';
    writeHostFiles(
      `[url "https://${hostAndPort}/"]\n\tinsteadOf = git@${host}:\n[credential]\n\thelper = store\n`,
      PASSWORD,
    );
    deepStrictEqual(await cloned(`git@${host}:private.git`), CLEAN);
  });
});
