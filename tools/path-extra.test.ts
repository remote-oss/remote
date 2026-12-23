import {deepStrictEqual} from 'node:assert';
import {existsSync, mkdtempSync, readdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {makePathExtra, pathExtraOf, withPathExtra} from './path-extra.ts';

describe('the stand-in folder every launch has first on its PATH (card #5622)', () => {
  it('#5622: the folder is first on the launch’s own PATH or, with none, on the run’s search path, once, and alone for an empty PATH', () => {
    const folder = pathExtraOf('/run');
    function join(...parts: string[]): string {
      return parts.join(path.delimiter);
    }
    deepStrictEqual(
      [
        withPathExtra({}, '/run', '/usr/bin').PATH,
        withPathExtra({PATH: '/run/nodocker-bin'}, '/run', '/usr/bin').PATH,
        withPathExtra({PATH: join(folder, '/usr/bin')}, '/run', '/x').PATH,
        withPathExtra(undefined, '/run', '').PATH,
        withPathExtra({HOME: '/h'}, '/run', '/usr/bin'),
      ],
      [
        join(folder, '/usr/bin'),
        join(folder, '/run/nodocker-bin'),
        join(folder, '/usr/bin'),
        folder,
        {HOME: '/h', PATH: join(folder, '/usr/bin')},
      ],
    );
  });

  it('#5622: on Windows the folder is joined with its backslashes and its delimiter', () => {
    deepStrictEqual(
      withPathExtra({PATH: 'C:\\Windows'}, 'C:\\run', '', path.win32).PATH,
      'C:\\run\\path-extra;C:\\Windows',
    );
  });

  it('#5622: the run’s folder is made empty', () => {
    const run = mkdtempSync(path.join(os.tmpdir(), 'path-extra-'));
    makePathExtra(run);
    deepStrictEqual(
      [existsSync(pathExtraOf(run)), readdirSync(pathExtraOf(run))],
      [true, []],
    );
  });
});
