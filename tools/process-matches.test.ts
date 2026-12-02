import {deepStrictEqual, rejects} from 'node:assert';
import {matchesOf} from '../tests/acceptance/windows/process-matches.ts';

/** The error `execFile` rejects with. */
function exited(
  code: unknown,
  stderr: unknown,
): Error & {code: unknown; stderr: unknown} {
  return Object.assign(new Error('Command failed'), {code, stderr});
}

describe('what a pgrep on the host found (card #3602)', () => {
  it('#3602: the output of a pgrep that found processes is returned as it is', async () => {
    deepStrictEqual(
      await matchesOf(() => Promise.resolve('12\n34\n')),
      '12\n34\n',
    );
  });

  it('#3602: a pgrep that exited with status 1 and wrote nothing found no process', async () => {
    deepStrictEqual(await matchesOf(() => Promise.reject(exited(1, ''))), '');
  });

  it('#3602: a failure that is not "nothing matches" is thrown: another status, a message on stderr, no exit at all', async () => {
    const failures = [
      exited(255, ''),
      exited(127, ''),
      exited(1, 'Error response from daemon: No such container: host'),
      exited(
        2,
        "pgrep: unrecognized option '--type=extensionHost'\n\nUsage:\n pgrep [options] <pattern>\n",
      ),
      exited(3, 'pgrep: fatal'),
      exited(1, undefined),
      new Error('spawn docker ENOENT'),
    ];
    for (const failure of failures) {
      await rejects(() => matchesOf(() => Promise.reject(failure)));
    }
  });
});
