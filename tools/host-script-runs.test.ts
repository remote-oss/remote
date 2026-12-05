import {deepStrictEqual} from 'node:assert';
import {
  describeHostScriptRuns,
  HOST_SCRIPT_SUFFIX,
} from './host-script-runs.ts';

describe('describeHostScriptRuns (card #4121)', () => {
  describeHostScriptRuns(
    'a suite on a Windows client',
    () => undefined,
    'win32',
  );
  describeHostScriptRuns('a suite on a Linux client', () => undefined, 'linux');
  describeHostScriptRuns(
    'a suite on a macOS client',
    () => undefined,
    'darwin',
  );

  it('#4120: on a Windows client the suite is skipped under its title and the suffix, and on Linux and macOS it runs as itself', function () {
    deepStrictEqual(
      this.test?.parent?.suites.map(suite => [
        suite.title,
        suite.isPending() ? 'skipped' : 'runs',
      ]),
      [
        [`a suite on a Windows client${HOST_SCRIPT_SUFFIX}`, 'skipped'],
        ['a suite on a Linux client', 'runs'],
        ['a suite on a macOS client', 'runs'],
      ],
    );
  });

  it('#4120: the suffix names the reason and the ruling', () => {
    deepStrictEqual(
      HOST_SCRIPT_SUFFIX,
      ' [host script: POSIX clients only, #4120]',
    );
  });
});
