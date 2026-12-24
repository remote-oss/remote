/**
 * @fileoverview The rule of the context key canReopenLocally: which windows are offered Reopen Folder Locally, by their
 * authority.
 */

import {deepStrictEqual} from 'node:assert';
import {encodeAuthority} from 'lib-authority';
import {canReopenLocallyOf} from '../../src/open/reopen-locally-key.ts';
import {volumePayloadOf} from '../../src/volumes/volume-payload.ts';

/** The payload of a window on the volume `data`: a clone, or one of the other kinds `changes` makes it. */
function volumePayload(changes: object = {}): string {
  return volumePayloadOf({
    kind: 'volume',
    repositoryPath: 'https://example.test/repo.git',
    volumeName: 'data',
    folder: 'repo',
    inspectVolume: false,
    ...changes,
  });
}

/** The authority of a dev container with `payload`, nested in the authority `outer` when there is one. */
function containerAuthority(payload: string, outer?: string): string {
  return `dev-container+${payload}${outer === undefined ? '' : `@${outer}`}`;
}

describe('the rule of canReopenLocally (card #5452, F-0406, F-0901 AC-27)', () => {
  const FOLDER = containerAuthority(
    Buffer.from('/home/u/project').toString('hex'),
  );

  it('F-0406: a folder window of this machine is offered Reopen Folder Locally', () => {
    deepStrictEqual(canReopenLocallyOf(FOLDER, 'linux'), true);
  });

  it('F-0901 AC-27, F-0406 AC-23 (c5452-key-volume): a volume clone and an explored volume of this machine are offered it', () => {
    deepStrictEqual(
      [
        containerAuthority(volumePayload()),
        containerAuthority(volumePayload({inspectVolume: true})),
      ].map(authority => canReopenLocallyOf(authority, 'linux')),
      [true, true],
    );
  });

  it('F-0406 AC-11 (c5452-key-recovery): the recovery window of a volume, left disconnected after a failed clone build, is offered it', () => {
    deepStrictEqual(
      canReopenLocallyOf(
        containerAuthority(volumePayload({recovery: true})),
        'linux',
      ),
      true,
    );
  });

  it('F-0406 AC-35 (c5452-key-outer): a volume window reached through an SSH remote or a tunnel is not offered it', () => {
    deepStrictEqual(
      ['ssh-remote+devbox', 'tunnel+mytunnel'].map(outer =>
        canReopenLocallyOf(containerAuthority(volumePayload(), outer), 'linux'),
      ),
      [false, false],
    );
  });

  it('F-0410 AC-26 (c6025-key-locally): a volume window cloned from a Remote - WSL window, whose payload names the distro, is offered it', () => {
    deepStrictEqual(
      canReopenLocallyOf(
        containerAuthority(volumePayload({wslDistro: 'Ubuntu'})),
        'linux',
      ),
      true,
    );
  });

  it('F-0406: no authority, a malformed one and a window of another family are not offered it', () => {
    deepStrictEqual(
      [
        undefined,
        'dev-container+zz',
        'no-plus-here',
        encodeAuthority({
          family: 'attached-container',
          target: {payload: volumePayload()},
          rawHostString: volumePayload(),
        }),
      ].map(authority => canReopenLocallyOf(authority, 'linux')),
      [false, false, false, false],
    );
  });
});
