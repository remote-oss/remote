import {deepStrictEqual} from 'node:assert';
import {candidateFolderOf} from '../../src/cli-bin/candidate-search.ts';
import {installWorld, type DiskEntry} from './install-world.ts';

const FOLDER: DiskEntry = {kind: 'folder'};

/** The folder offered on `platform` for `entries` and `pathText`. */
function offered(
  platform: 'linux' | 'darwin',
  pathText: string,
  entries: Record<string, DiskEntry>,
): Promise<string | undefined> {
  const world = installWorld({entries});
  return candidateFolderOf(
    {platform, home: '/home/user', pathText, delimiter: ':'},
    world.ports.candidates,
  );
}

describe('the folder the install command offers', () => {
  it('F-1201 AC-2, AC-18: ~/bin comes before ~/.local/bin whichever the PATH lists first', async () => {
    const entries = {'/home/user/bin': FOLDER, '/home/user/.local/bin': FOLDER};
    deepStrictEqual(
      [
        await offered('linux', '/home/user/.local/bin:/home/user/bin', entries),
        await offered('linux', '/home/user/bin:/home/user/.local/bin', entries),
      ],
      ['/home/user/bin', '/home/user/bin'],
    );
  });

  it('F-1201 AC-6, AC-7, AC-27, AC-28: a folder off the PATH, absent, or not one of the two names is never offered', async () => {
    deepStrictEqual(
      [
        await offered('linux', '/usr/bin', {}),
        await offered('linux', '/home/user/bin', {}),
        await offered('linux', '/opt/tools', {'/opt/tools': FOLDER}),
        await offered('linux', '/usr/bin', {'/home/user/.local/bin': FOLDER}),
      ],
      [undefined, undefined, undefined, undefined],
    );
  });

  it('F-1201 AC-7: an absent ~/bin on the PATH is skipped and ~/.local/bin is offered', async () => {
    deepStrictEqual(
      await offered('linux', '/home/user/bin:/home/user/.local/bin', {
        '/home/user/.local/bin': FOLDER,
      }),
      '/home/user/.local/bin',
    );
  });

  it('F-1201 AC-53: a file at ~/bin on the PATH ends the search; off the PATH it is skipped', async () => {
    const entries: Record<string, DiskEntry> = {
      '/home/user/bin': {kind: 'file'},
      '/home/user/.local/bin': FOLDER,
    };
    deepStrictEqual(
      [
        await offered('linux', '/home/user/bin:/home/user/.local/bin', entries),
        await offered('linux', '/home/user/.local/bin', entries),
      ],
      [undefined, '/home/user/.local/bin'],
    );
  });

  it('F-1201 AC-60: a PATH entry is matched by its exact text, so a trailing slash does not count', async () => {
    const entries = {'/home/user/bin': FOLDER, '/home/user/.local/bin': FOLDER};
    deepStrictEqual(
      [
        await offered('linux', '/home/user/bin/', entries),
        await offered('linux', '/home/user/bin', entries),
        await offered('linux', '/home/user/.local/bin/', entries),
      ],
      [undefined, '/home/user/bin', undefined],
    );
  });

  it('F-1201 AC-62, AC-63, AC-65, AC-66, AC-67: macOS offers /usr/local/bin last, only when it is on the PATH and the user can write it', async () => {
    const writable = {'/usr/local/bin': FOLDER};
    const rooted = {
      '/usr/local/bin': {kind: 'folder', writable: false} as const,
    };
    deepStrictEqual(
      [
        await offered('darwin', '/usr/local/bin', writable),
        await offered('darwin', '/usr/bin', writable),
        await offered('darwin', '/usr/local/bin', rooted),
        await offered('darwin', '/usr/local/bin', {}),
        await offered('darwin', '/home/user/bin:/usr/local/bin', {
          ...writable,
          '/home/user/bin': FOLDER,
        }),
        await offered('darwin', '/home/user/bin:/usr/local/bin', {
          ...writable,
          '/home/user/bin': {kind: 'file'},
        }),
        await offered('linux', '/usr/local/bin', writable),
      ],
      [
        '/usr/local/bin',
        undefined,
        undefined,
        undefined,
        '/home/user/bin',
        undefined,
        undefined,
      ],
    );
  });
});
