import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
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

/** The file of the configuration under `root` for the folder `folder`, in the form of the host's own paths. */
function configurationIn(root: string, folder: string): string {
  return path.join(
    path.resolve(root),
    ...folder.split('/'),
    '.devcontainer',
    'devcontainer.json',
  );
}

describe('the configuration of a clone under the repository configuration roots (F-0102 AC-12)', () => {
  it('F-0102 AC-12, 7.E4: the first root holding <host>/<owner>/<repo>/.devcontainer/devcontainer.json wins, and roots after it are not read', async () => {
    const host = hostOf({
      [configurationIn('/b', 'github.com/o/r')]: 'second',
      [configurationIn('/c', 'github.com/o/r')]: 'third',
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
        {file: configurationIn('/b', 'github.com/o/r'), text: 'second'},
        [
          configurationIn('/a', 'github.com/o/r'),
          configurationIn('/b', 'github.com/o/r'),
        ],
      ],
    );
  });

  it('F-0102 AC-12, 7.E4: the other shapes of folder never match: <host>/<repo>, a bare name, <host>/<owner>/<repo>.git and unknown-owner/<repo>', async () => {
    const host = hostOf({
      [configurationIn('/a', 'github.com/r')]: 'host-repo',
      [configurationIn('/a', 'r')]: 'bare',
      [configurationIn('/a', 'github.com/o/r.git')]: 'suffix',
      [configurationIn('/a', 'unknown-owner/r')]: 'unknown',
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
    const host = hostOf({[configurationIn('/a', 'github.com/o/r')]: 'text'});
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
