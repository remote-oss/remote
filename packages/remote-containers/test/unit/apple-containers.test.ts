import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  APPLE_LIST_ARGUMENTS,
  appleContainersOf,
  appleEngineHostOf,
  appleListCommand,
  appleListingOf,
  appleProgramIn,
  appleSearchFolders,
  isExecutableFile,
} from '../../src/attach/apple-containers.ts';
import type {
  EngineHost,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import {KEEPS_MODES} from '../../../../tools/platform-scope.ts';

/** The listing text of the CLI for the containers `[id, image]`. */
function listingOf(...entries: Array<[string, string | undefined]>): string {
  return JSON.stringify(
    entries.map(([name, reference]) => ({
      status: 'running',
      configuration: {
        id: name,
        image: reference === undefined ? {} : {reference},
      },
    })),
  );
}

/** The engine host whose run answers `outcome` and notes its arguments. */
function hostAnswering(
  outcome: EngineRunOutcome,
  seen: string[][] = [],
): EngineHost {
  return {
    // eslint-disable-next-line id-length -- the port's method is named run
    run: argv => {
      seen.push([...argv]);
      return Promise.resolve(outcome);
    },
    spawn: () => Promise.resolve({kind: 'failed', detail: 'none'}),
  };
}

describe('the Apple container CLI (card #3033)', () => {
  it('F-0605 PRE-4: the folders are those of the PATH, then /usr/local/bin unless the PATH names it', () => {
    deepStrictEqual(
      [
        appleSearchFolders('/a:/b', ':'),
        appleSearchFolders('/a:/usr/local/bin:/b', ':'),
        appleSearchFolders(undefined, ':'),
        appleSearchFolders('', ':'),
      ],
      [
        ['/a', '/b', '/usr/local/bin'],
        ['/a', '/usr/local/bin', '/b'],
        ['/usr/local/bin'],
        ['/usr/local/bin'],
      ],
    );
  });

  it('F-0605 PRE-4: the program is the first folder’s that has it, and none when no folder has it', async () => {
    function hasProgram(file: string): Promise<boolean> {
      return Promise.resolve(
        file === '/b/container' || file === '/c/container',
      );
    }
    deepStrictEqual(
      [
        await appleProgramIn(['/a', '/b', '/c'], hasProgram),
        await appleProgramIn(['/a'], hasProgram),
        await appleProgramIn([], hasProgram),
      ],
      ['/b/container', undefined, undefined],
    );
  });

  it('F-0605 AC-13, AC-15, AC-17: the listing is `ls --format json`, with no --all, so only running containers are listed, and a failed listing names that command', () => {
    deepStrictEqual(
      [appleListCommand('/usr/local/bin/container'), APPLE_LIST_ARGUMENTS],
      ['/usr/local/bin/container ls --format json', ['ls', '--format', 'json']],
    );
  });

  it('F-0605 AC-13: the listing is read in the CLI’s order, with a note for an entry with no id (left out) and one with no image reference', () => {
    const text = JSON.stringify([
      {configuration: {id: 'web', image: {reference: 'nginx:1'}}},
      {configuration: {image: {reference: 'x'}}},
      'text',
      {configuration: {id: 'bare'}},
    ]);
    deepStrictEqual(appleContainersOf(text), {
      containers: [
        {name: 'web', image: 'nginx:1'},
        {name: 'bare', image: ''},
      ],
      notes: [
        'entry 1 of the listing has no container id and is left out',
        'entry 2 of the listing has no container id and is left out',
        'the container bare has no image reference in the listing',
      ],
    });
  });

  it('F-0605 AC-17: a listing that is no JSON array is none', () => {
    deepStrictEqual(
      [appleContainersOf('not json'), appleContainersOf('{"a": 1}')],
      [undefined, undefined],
    );
  });

  it('F-0605 AC-13, AC-17: a listing runs with the listing arguments, and ends as the containers or as a failure with its detail', async () => {
    const seen: string[][] = [];
    const signal = new AbortController().signal;
    function ranWith(
      status: number | undefined,
      stdout: string,
      stderr = '',
    ): EngineRunOutcome {
      return {
        kind: 'ran',
        status,
        stdout,
        stderr,
      };
    }
    deepStrictEqual(
      [
        await appleListingOf(
          hostAnswering(ranWith(0, listingOf(['web', 'nginx:1'])), seen),
          signal,
        ),
        await appleListingOf(
          hostAnswering({kind: 'failed', detail: 'no such file'}),
          signal,
        ),
        await appleListingOf(
          hostAnswering(ranWith(1, '', ' service down \n')),
          signal,
        ),
        await appleListingOf(hostAnswering(ranWith(undefined, '')), signal),
        await appleListingOf(hostAnswering(ranWith(0, 'oops')), signal),
        seen,
      ],
      [
        {
          kind: 'listed',
          containers: [{name: 'web', image: 'nginx:1'}],
          notes: [],
        },
        {kind: 'failed', detail: 'no such file'},
        {kind: 'failed', detail: 'service down'},
        {kind: 'failed', detail: 'the status undefined'},
        {kind: 'failed', detail: 'the listing is not a JSON array'},
        [['ls', '--format', 'json']],
      ],
    );
  });

  describe('on files of this machine', () => {
    let folder = '';

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'apple-program-'));
    });

    afterEach(() => {
      rmSync(folder, {recursive: true, force: true});
    });

    it('F-0605 PRE-4: a regular file the user may run is the program, and a file that is not runnable, a folder and a missing path are not', async () => {
      const runnable = path.join(folder, 'runnable');
      writeFileSync(runnable, '#!/bin/sh\n');
      chmodSync(runnable, 0o755);
      const plain = path.join(folder, 'plain');
      writeFileSync(plain, 'x');
      chmodSync(plain, 0o644);
      const inner = path.join(folder, 'folder');
      mkdirSync(inner);
      deepStrictEqual(
        await Promise.all(
          [runnable, plain, inner, path.join(folder, 'none')].map(
            isExecutableFile,
          ),
        ),
        [true, !KEEPS_MODES, false, false],
      );
    });
  });
});

describe('the container program as an engine (card 3033, second part)', () => {
  /** An engine that records the program it was made for and answers every call. */
  function hostsOf(made: string[]): (program: string) => EngineHost {
    return program => {
      made.push(program);
      return {
        // eslint-disable-next-line id-length -- the port's method is named run
        run: () =>
          Promise.resolve({kind: 'ran', status: 0, stdout: 'ran', stderr: ''}),
        spawn: () => Promise.resolve({kind: 'failed', detail: 'spawned'}),
      };
    };
  }
  const never = {cancellation: new AbortController().signal};

  it('F-0605 PRE-4: the program is looked for at each call, and a call runs the one found then', async () => {
    const made: string[] = [];
    const found = ['/a/container', '/usr/local/bin/container'];
    const host = appleEngineHostOf(
      () => Promise.resolve(found.shift()),
      hostsOf(made),
    );
    await host.run(['ls'], {kind: 'none'}, never);
    await host.spawn(['exec'], never);
    deepStrictEqual(made, ['/a/container', '/usr/local/bin/container']);
  });

  it('F-0605 PRE-4: with no program found a run and a spawn fail with the reason, and nothing is made', async () => {
    const made: string[] = [];
    const host = appleEngineHostOf(
      () => Promise.resolve(undefined),
      hostsOf(made),
    );
    deepStrictEqual(
      [
        await host.run(['ls'], {kind: 'none'}, never),
        await host.spawn([], never),
        made,
      ],
      [
        {kind: 'failed', detail: 'the container program was not found'},
        {kind: 'failed', detail: 'the container program was not found'},
        [],
      ],
    );
  });
});
