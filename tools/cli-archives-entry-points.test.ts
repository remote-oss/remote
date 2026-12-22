import {spawnSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {deepStrictEqual} from 'node:assert';
import {REPOSITORY_ROOT} from './repository.ts';

/** The run's own environment, which a variable of the hosted jobs must not turn into another refusal. */
const LOCAL_ENVIRONMENT = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => name !== 'CI' && name !== 'GITHUB_ACTIONS',
  ),
);

/** What an entry point printed and how it ended when run with `HARNESS_CLI_ARCHIVES_DIR` naming `folder`. */
function runWith(
  entryPoint: string,
  folder: string,
): {status: number | null; refusals: string[]} {
  const child = spawnSync(
    process.execPath,
    [
      path.join(REPOSITORY_ROOT, 'tools', entryPoint),
      ...(entryPoint === 'acceptance.ts' ? ['--editor', 'vscodium'] : []),
      '--launches',
      'cli-path',
    ],
    {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
      env: {...LOCAL_ENVIRONMENT, HARNESS_CLI_ARCHIVES_DIR: folder},
    },
  );
  return {
    status: child.status,
    refusals: `${child.stdout}\n${child.stderr}`
      .split('\n')
      .filter(line => line.includes('HARNESS_CLI_ARCHIVES_DIR')),
  };
}

describe('the entry points that pass HARNESS_CLI_ARCHIVES_DIR on (#4004)', () => {
  for (const entryPoint of ['fetch-cli-archives.ts', 'acceptance.ts']) {
    it(`${entryPoint} gives the variable's folder to the fetch: a folder this user can write is refused, naming the variable, where an ignored variable would ask for the token`, () => {
      const folder = mkdtempSync(path.join(tmpdir(), 'cli-archives-entry-'));
      const {status, refusals} = runWith(entryPoint, folder);
      deepStrictEqual(
        [
          status !== 0,
          refusals.map(line => line.replaceAll(folder, '<folder>')),
        ],
        [
          true,
          [
            `${entryPoint === 'acceptance.ts' ? 'acceptance' : 'fetch-cli-archives'}: HARNESS_CLI_ARCHIVES_DIR=<folder>: the folder is writable by this user, which would make the pins moot`,
          ],
        ],
      );
    });
  }
});
