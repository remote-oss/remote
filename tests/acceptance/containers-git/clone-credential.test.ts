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
  removeClone,
  startClone,
} from '../containers-volume/volume-clones.ts';
import {
  closeWindow,
  connectedToContainer,
  readUserSettings,
  restoreUserSettings,
  runLabelArguments,
  userSettings,
  variable,
  windowState,
} from '../windows/harness.ts';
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

/**
 * The bootstrap image of the rows, which takes the custom image's path (F-0704): the tools of our own image, built by
 * the run on Alpine with the same packages, and the run's authority in its trust store, so that only the trust store
 * differs and TLS verification stays on (athena's conditions on #2088, 2026-12-05).
 */
async function bootstrapImageWithAuthority(authority: string): Promise<string> {
  const imageTag = `vsc-volume-bootstrap-run-ca:${variable('HARNESS_RUN_ID')}`;
  const context = path.join(variable('HARNESS_RUN_FOLDER'), 'c4663-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(path.join(context, 'run-ca.crt'), authority);
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      'FROM alpine:3.20',
      'RUN apk add --no-cache ca-certificates docker-cli docker-cli-compose git git-lfs nodejs openssh-client',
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

  /** Clones the repository with the run's bootstrap image and the helper location `none`, and what the clone made. */
  async function cloned(typed?: string): Promise<{
    remoteName: string | null;
    volumes: number;
  }> {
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
    await startClone(source);
    await connectedToContainer(FOLDER, 300_000);
    const shown = {
      remoteName: (await windowState(FOLDER)).remoteName,
      volumes: (await clonedVolumes(source)).length,
    };
    await closeWindow(FOLDER);
    return shown;
  }

  it('F-1002 AC-9 (c2088-ac9-host-helper): an HTTPS repository whose account is only in the host’s credential store is cloned in a volume without a prompt, with the helper location none and a bootstrap image of our tools plus the run’s authority', async () => {
    writeHostFiles('[credential]\n\thelper = store\n', PASSWORD);
    deepStrictEqual(await cloned(), {remoteName: 'dev-container', volumes: 1});
  });

  it('#4661 (c4661-reset-program-helper): a host configuration that resets the helper list and then names a program helper answers the clone with the program’s account, not the store’s wrong one', async () => {
    writeHostFiles(
      `[credential]\n\thelper = store\n\thelper =\n\thelper = ${writeProgramHelper()}\n`,
      'wrong-password',
    );
    deepStrictEqual(await cloned(), {remoteName: 'dev-container', volumes: 1});
  });

  it('#4661 (c4661-http-path-helper): a host configuration with useHttpPath for the repository’s address and a helper that answers only for the full path clones in a volume, because the staged configuration makes the bootstrap’s Git send the path', async () => {
    const address = repository?.url.split('/').slice(0, 3).join('/') ?? '';
    writeHostFiles(
      `[credential "${address}"]\n\tuseHttpPath = true\n[credential]\n\thelper = ${writeProgramHelper('private.git')}\n`,
    );
    deepStrictEqual(await cloned(), {remoteName: 'dev-container', volumes: 1});
  });

  it('#4661 (c4661-insteadof-clone): a host url.<base>.insteadOf turns the source’s scp-style address into the served HTTPS one, so the clone in a volume goes over it with the account from the host’s store', async () => {
    const hostAndPort = repository?.hostAndPort ?? '';
    const host = hostAndPort.split(':')[0] ?? '';
    writeHostFiles(
      `[url "https://${hostAndPort}/"]\n\tinsteadOf = git@${host}:\n[credential]\n\thelper = store\n`,
      PASSWORD,
    );
    deepStrictEqual(await cloned(`git@${host}:private.git`), {
      remoteName: 'dev-container',
      volumes: 1,
    });
  });
});
