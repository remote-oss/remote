/**
 * @fileoverview The rule of canReopenInSSH (card #5613, F-0406 AC-4, AC-35) and that it never agrees with canReopenLocally.
 */

import {deepStrictEqual} from 'node:assert';
import {encodeAuthority} from 'lib-authority';
import {
  devContainerPayloadOf,
  type DevContainerFolder,
} from '../../src/authority/payload.ts';
import {
  canReopenInSSHOf,
  isSSHAuthority,
  volumeOnSSHOf,
} from '../../src/open/reopen-in-ssh-key.ts';
import {canReopenLocallyOf} from '../../src/open/reopen-locally-key.ts';
import {volumePayloadOf} from '../../src/volumes/volume-payload.ts';

const CONFIG_PATH = '/home/u/p/.devcontainer/devcontainer.json';

/** The authority of a dev container with `payload`, nested in the authority `outer` when there is one. */
function containerAuthority(payload: string, outer?: string): string {
  return `dev-container+${payload}${outer === undefined ? '' : `@${outer}`}`;
}

/** The payload of a clone window on the volume `data`. */
function volumePayload(): string {
  return volumePayloadOf({
    kind: 'volume',
    repositoryPath: 'https://example.test/repo.git',
    volumeName: 'data',
    folder: 'repo',
    inspectVolume: false,
  });
}

/** The payload of a folder whose configuration is a `scheme` address on `authority`, or a file of this machine. */
function folderPayload(
  scheme: 'file' | 'vscode-remote',
  authority = '',
): string {
  const folder: DevContainerFolder = {
    kind: 'folder',
    hostPath: '/home/u/p',
    localDocker: false,
    configFile: {
      $mid: 1,
      external:
        scheme === 'file'
          ? `file://${CONFIG_PATH}`
          : `vscode-remote://${encodeURIComponent(authority)}${CONFIG_PATH}`,
      path: CONFIG_PATH,
      scheme,
    },
  };
  return devContainerPayloadOf(folder);
}

/** Every authority form the two rules are asked about: what each says, and what the two say together. */
const FORMS: Record<string, string | undefined> = {
  localFolder: containerAuthority(folderPayload('file')),
  sshFolder: containerAuthority(
    folderPayload('vscode-remote', 'ssh-remote+devbox'),
    'ssh-remote+devbox',
  ),
  tunnelFolder: containerAuthority(
    folderPayload('vscode-remote', 'tunnel+mytunnel'),
    'tunnel+mytunnel',
  ),
  forgedFolder: containerAuthority(
    folderPayload('vscode-remote', 'ssh-remote+other'),
    'ssh-remote+devbox',
  ),
  localVolume: containerAuthority(volumePayload()),
  sshVolume: containerAuthority(volumePayload(), 'ssh-remote+devbox'),
  tunnelVolume: containerAuthority(volumePayload(), 'tunnel+mytunnel'),
  malformed: 'dev-container+zz',
  otherFamily: encodeAuthority({
    family: 'attached-container',
    target: {payload: volumePayload()},
    rawHostString: volumePayload(),
  }),
  none: undefined,
};

describe('the rule of canReopenInSSH (card #5613, F-0406 AC-4, AC-35)', () => {
  it('F-0406 AC-4: a folder window reached through an SSH window is offered Reopen Folder in SSH, and one of this machine is not', () => {
    deepStrictEqual(
      [FORMS.sshFolder, FORMS.localFolder].map(authority =>
        canReopenInSSHOf(authority, 'linux'),
      ),
      [true, false],
    );
  });

  it('F-0406 AC-35: a volume window whose volume lives on an SSH host is offered it, and a volume of this machine or of a tunnel is not', () => {
    deepStrictEqual(
      [FORMS.sshVolume, FORMS.localVolume, FORMS.tunnelVolume].map(authority =>
        canReopenInSSHOf(authority, 'linux'),
      ),
      [true, false, false],
    );
  });

  it('F-0406 AC-4: a folder through a tunnel, one whose address is another host’s, a malformed authority, another family and none are not offered it', () => {
    deepStrictEqual(
      [
        FORMS.tunnelFolder,
        FORMS.forgedFolder,
        FORMS.malformed,
        FORMS.otherFamily,
        FORMS.none,
      ].map(authority => canReopenInSSHOf(authority, 'linux')),
      [false, false, false, false, false],
    );
  });

  it('F-0406 AC-35: only the volume of an SSH host is a volume on SSH, and an authority of the SSH family says so', () => {
    deepStrictEqual(
      [
        volumeOnSSHOf(FORMS.sshVolume),
        volumeOnSSHOf(FORMS.tunnelVolume),
        volumeOnSSHOf(FORMS.sshFolder),
        volumeOnSSHOf(undefined),
        isSSHAuthority('ssh-remote+host'),
        isSSHAuthority('tunnel+host'),
      ],
      [true, false, false, false, true, false],
    );
  });

  it('F-0406 AC-4, AC-35: no authority sets both canReopenLocally and canReopenInSSH', () => {
    deepStrictEqual(
      Object.entries(FORMS).filter(
        ([, authority]) =>
          canReopenLocallyOf(authority, 'linux') &&
          canReopenInSSHOf(authority, 'linux'),
      ),
      [],
    );
  });
});
