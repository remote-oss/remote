import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {HostChannel} from 'lib-host';
import {hostFolderMade} from '../../src/connect/host-folder.ts';
import {localHostChannel} from './local-host-channel.fixture.ts';

const NEVER = new AbortController().signal;

describe('a folder made on the SSH host (card #4391)', () => {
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
});
