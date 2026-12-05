import {deepStrictEqual} from 'node:assert';
import {externalConfigurationOf} from '../../src/volumes/external-configuration.ts';

/** A host holding `files` by their path, and the files that were asked for. */
function hostOf(files: Record<string, string>): {
  asked: string[];
  readText: (file: string) => Promise<string | undefined>;
} {
  const asked: string[] = [];
  return {
    asked,
    readText: file => {
      asked.push(file);
      return Promise.resolve(files[file]);
    },
  };
}

const MIRRORED = '.devcontainer/devcontainer.json';

describe('the configuration of a clone under the repository configuration roots (F-0102 AC-12)', () => {
  it('F-0102 AC-12, 7.E4: the first root holding <host>/<owner>/<repo>/.devcontainer/devcontainer.json wins, and roots after it are not read', async () => {
    const host = hostOf({
      [`/b/github.com/o/r/${MIRRORED}`]: 'second',
      [`/c/github.com/o/r/${MIRRORED}`]: 'third',
    });
    deepStrictEqual(
      [
        await externalConfigurationOf(
          ['/a', '/b', '/c'],
          'https://github.com/o/r',
          host.readText,
        ),
        host.asked,
      ],
      [
        {file: `/b/github.com/o/r/${MIRRORED}`, text: 'second'},
        [`/a/github.com/o/r/${MIRRORED}`, `/b/github.com/o/r/${MIRRORED}`],
      ],
    );
  });

  it('F-0102 AC-12, 7.E4: the other shapes of folder never match: <host>/<repo>, a bare name, <host>/<owner>/<repo>.git and unknown-owner/<repo>', async () => {
    const host = hostOf({
      [`/a/github.com/r/${MIRRORED}`]: 'host-repo',
      [`/a/r/${MIRRORED}`]: 'bare',
      [`/a/github.com/o/r.git/${MIRRORED}`]: 'suffix',
      [`/a/unknown-owner/r/${MIRRORED}`]: 'unknown',
    });
    deepStrictEqual(
      await externalConfigurationOf(
        ['/a'],
        'https://github.com/o/r',
        host.readText,
      ),
      undefined,
    );
  });

  it('F-0102 AC-12: a URL with .git, an scp address and an ssh address map to the same folder, and a URL that maps to none, or out of the root, has no configuration', async () => {
    const host = hostOf({[`/a/github.com/o/r/${MIRRORED}`]: 'text'});
    const found = await Promise.all(
      [
        'https://github.com/o/r.git',
        'git@github.com:o/r.git',
        'ssh://git@github.com/o/r',
        'file:///o/r',
        'https://github.com/../x',
        'local-folder',
      ].map(url => externalConfigurationOf(['/a'], url, host.readText)),
    );
    deepStrictEqual(
      found.map(each => each?.text),
      ['text', 'text', 'text', undefined, undefined, undefined],
    );
  });

  it('F-0102 AC-12: no roots means no configuration, and nothing is read', async () => {
    const host = hostOf({});
    deepStrictEqual(
      [
        await externalConfigurationOf(
          [],
          'https://github.com/o/r',
          host.readText,
        ),
        host.asked,
      ],
      [undefined, []],
    );
  });
});
