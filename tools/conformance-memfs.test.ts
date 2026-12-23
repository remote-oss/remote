import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  main,
  MEMFS_PACKAGE,
  MEMFS_SAMPLE,
  sourceOutputs,
} from './conformance-memfs.ts';
import {messageOf, REPOSITORY_ROOT} from './repository.ts';

/** The message `run` throws, or `undefined` when it returns. */
function thrown(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (caught) {
    return messageOf(caught);
  }
}

/** Ignores a command line's output. */
function discard(): void {
  // the output is not checked
}

describe('the memfs sample of the conformance replay (#5707)', () => {
  it('pins a full commit, and its package name is the one the runner installs a fixture extension by', () => {
    const caselib = readFileSync(
      path.join(REPOSITORY_ROOT, 'tests/conformance/runner/encode/caselib.py'),
      'utf8',
    );
    deepStrictEqual(
      [
        /^[0-9a-f]{40}$/.test(MEMFS_SAMPLE.commit),
        caselib.includes(`"${MEMFS_PACKAGE}": ("vsix", None)`),
      ],
      [true, true],
    );
  });

  it('source prints the checkout and the package as step outputs, one line each', () => {
    let written = '';
    const status = main(['source'], text => {
      written += text;
    });
    deepStrictEqual(
      [status, written, written === sourceOutputs()],
      [
        0,
        `repository=${MEMFS_SAMPLE.repository}\nref=${MEMFS_SAMPLE.commit}\nfolder=fsprovider-sample\npublisher=memfs-sample\npackage=memfs-sample.vsix\n`,
        true,
      ],
    );
  });

  it('a command line other than source throws its usage', () => {
    deepStrictEqual(
      [
        thrown(() => main([], discard)),
        thrown(() => main(['source', 'more'], discard)),
        thrown(() => main(['build'], discard)),
      ],
      Array.from({length: 3}, () => 'usage: conformance-memfs.ts source'),
    );
  });
});
