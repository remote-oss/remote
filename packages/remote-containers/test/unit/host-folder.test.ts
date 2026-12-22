import {deepStrictEqual} from 'node:assert';
import {chmodSync, mkdirSync, mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {HostChannel} from 'lib-host';
import {
  hostFolderMade,
  hostStorageFolder,
} from '../../src/connect/host-folder.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {localHostChannel} from './local-host-channel.fixture.ts';

const NEVER = new AbortController().signal;

describeHostScriptRuns('a folder made on the SSH host (card #4391)', () => {
  let temporary = '';

  beforeEach(() => {
    temporary = mkdtempSync(path.join(tmpdir(), 'host-folder-'));
  });

  afterEach(() => {
    rmSync(temporary, {recursive: true, force: true});
  });

  /** The channel of this machine, whose temporary folder is `folder`. */
  function channelWith(folder: string): HostChannel {
    return localHostChannel({
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      TMPDIR: folder,
    });
  }

  it('F-1302 AC-12: each call makes its own folder under the temporary folder, named from the prefix, for the user alone', async () => {
    const channel = channelWith(temporary);
    const first = await hostFolderMade(channel, 'probe-', NEVER);
    const second = await hostFolderMade(channel, 'probe-', NEVER);
    deepStrictEqual(
      [
        [first, second].map(folder => path.dirname(folder)),
        [first, second].map(folder =>
          /^probe-\w{8}$/u.test(path.basename(folder)),
        ),
        first === second,
        [first, second].map(folder => statSync(folder).mode & 0o777),
      ],
      [[temporary, temporary], [true, true], false, [0o700, 0o700]],
    );
  });

  it('F-1302 AC-12: a temporary folder that is not there is a failure that says the folder was not made', async () => {
    const missing = path.join(temporary, 'absent');
    const message = await hostFolderMade(
      channelWith(missing),
      'probe-',
      NEVER,
    ).then(
      () => 'made',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    );
    deepStrictEqual(
      message,
      'a folder was not made on the host: the script on the host ended with status 1',
    );
  });

  it('F-1302 AC-12: a script that exits well and names no folder is a failure too', async () => {
    const silent: HostChannel = {
      ...channelWith(temporary),
      runScript: () => Promise.resolve({kind: 'exited', status: 0}),
    };
    const message = await hostFolderMade(silent, 'probe-', NEVER).then(
      () => 'made',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    );
    deepStrictEqual(
      message,
      'a folder was not made on the host: the script gave no path',
    );
  });

  /** The channel of this machine whose home is `temporary` and which has no state folder set, or `state` as it. */
  function homeChannel(state?: string): HostChannel {
    return localHostChannel({
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: temporary,
      ...(state === undefined ? {} : {XDG_STATE_HOME: state}),
    });
  }

  it('F-0705 AC-26: the storage folder is the user’s own under the state folder, made once and for the user alone, under the home when no state folder is set', async () => {
    const underHome = await hostStorageFolder(homeChannel(), NEVER);
    const again = await hostStorageFolder(homeChannel(), NEVER);
    const state = path.join(temporary, 'state');
    const underState = await hostStorageFolder(homeChannel(state), NEVER);
    deepStrictEqual(
      [
        underHome,
        again,
        underState,
        statSync(underHome).mode & 0o777,
        statSync(underState).mode & 0o777,
      ],
      [
        path.join(temporary, '.local/state/remote-oss/remote-containers'),
        path.join(temporary, '.local/state/remote-oss/remote-containers'),
        path.join(state, 'remote-oss/remote-containers'),
        0o700,
        0o700,
      ],
    );
  });

  it('F-0705 AC-26: a storage folder with the group bit set, as a home folder that sets it hands to what is made under it, is still the user’s alone and is used', async () => {
    const folder = path.join(
      temporary,
      '.local/state/remote-oss/remote-containers',
    );
    mkdirSync(folder, {recursive: true});
    chmodSync(folder, 0o2700);
    deepStrictEqual(await hostStorageFolder(homeChannel(), NEVER), folder);
  });

  it('F-0705 AC-26: a storage folder whose mode adds only the setgid or sticky bit to the user’s own is used, and one that also gives the group or others the execute bit is refused', async () => {
    const folder = path.join(
      temporary,
      '.local/state/remote-oss/remote-containers',
    );
    mkdirSync(folder, {recursive: true});
    const outcomes: string[] = [];
    for (const mode of [0o2700, 0o1700, 0o2710, 0o1701]) {
      chmodSync(folder, mode);
      outcomes.push(
        await hostStorageFolder(homeChannel(), NEVER).then(
          () => 'used',
          () => 'refused',
        ),
      );
    }
    deepStrictEqual(outcomes, ['used', 'used', 'refused', 'refused']);
  });

  it('F-0705 AC-26: a storage folder that is not the user’s alone is refused', async () => {
    const folder = path.join(
      temporary,
      '.local/state/remote-oss/remote-containers',
    );
    mkdirSync(folder, {recursive: true});
    chmodSync(folder, 0o755);
    const message = await hostStorageFolder(homeChannel(), NEVER).then(
      () => 'made',
      (error: unknown) => (error instanceof Error ? error.message : ''),
    );
    deepStrictEqual(
      message,
      'a folder was not made on the host: the script on the host ended with status 1',
    );
  });
});
