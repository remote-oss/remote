import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {chosenLaunches} from './acceptance.ts';
import {launchesOf, launchGroupOf} from './acceptance-launches.ts';
import {
  type Part,
  type PartsTable,
  PARTS_TABLE,
  partsOfTable,
  suiteFilesIn,
} from './acceptance-parts.ts';
import {releaseOf} from './release-tag.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {
  jobsOfTag,
  matrixOfTag,
  partsOfScope,
  TAG_SCOPES,
  tagScopeOf,
  UNSCOPED,
} from './tag-scope.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('tag-scope (card #3442)', () => {
  const launches = launchesOf(REPOSITORY_ROOT);
  const tableParts = partsOfTable(
    launches,
    JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable,
    suiteFilesIn(REPOSITORY_ROOT),
  );

  /** The current release tag of the package in `folder`, at its manifest's version. */
  function tagOf(folder: string): string {
    const manifest = JSON.parse(
      readFileSync(
        path.join(REPOSITORY_ROOT, 'packages', folder, 'package.json'),
        'utf8',
      ),
    ) as {version: string};
    return `${folder}-v${manifest.version}`;
  }

  /** The launch groups of each part's launches, joined, per part. */
  function groupsOfParts(parts: readonly Part[]): string[] {
    return parts.map(part => {
      const made = chosenLaunches(launches, part.launches.split(','));
      return typeof made === 'string'
        ? made
        : [...new Set(made.map(launch => launchGroupOf(launch)))].join('+');
    });
  }

  /** The parts of the scope of the package in `folder`, at the real table. */
  function scopedParts(folder: string): Part[] {
    const parts = partsOfScope(tableParts, launches, tagScopeOf(folder));
    return typeof parts === 'string' ? [] : parts;
  }

  it('names a scope for every releasable package, and none for a package the release does not list', () => {
    const releasable = JSON.parse(
      readFileSync(
        path.join(REPOSITORY_ROOT, 'tools/release-packages.json'),
        'utf8',
      ),
    ) as string[];
    deepStrictEqual(
      [...TAG_SCOPES.keys()].toSorted(),
      [...releasable].toSorted(),
    );
  });

  it('runs an SSH tag on the ssh and hosts parts only, never a containers or explorer part, with the jobs remote-ssh exercises', () => {
    deepStrictEqual(
      [
        [...new Set(groupsOfParts(scopedParts('remote-ssh')))].toSorted(),
        [...new Set(groupsOfParts(scopedParts('remote-ssh-edit')))].toSorted(),
        scopedParts('remote-ssh').length,
        jobsOfTag(REPOSITORY_ROOT, tagOf('remote-ssh')),
        jobsOfTag(REPOSITORY_ROOT, tagOf('remote-ssh-edit')),
      ],
      [
        ['hosts', 'ssh'],
        ['hosts', 'ssh'],
        tableParts.filter(part =>
          ['ssh', 'hosts'].includes(groupsOfParts([part])[0] ?? ''),
        ).length,
        ['host-variants=true', 'real-server=true'],
        ['host-variants=false', 'real-server=false'],
      ],
    );
  });

  it('runs an explorer tag on the explorer parts and a containers tag on the containers parts, with neither job', () => {
    deepStrictEqual(
      [
        [...new Set(groupsOfParts(scopedParts('remote-explorer')))],
        [...new Set(groupsOfParts(scopedParts('remote-containers')))],
        jobsOfTag(REPOSITORY_ROOT, tagOf('remote-explorer')),
        jobsOfTag(REPOSITORY_ROOT, tagOf('remote-containers')),
      ],
      [
        ['explorer'],
        ['containers'],
        ['host-variants=false', 'real-server=false'],
        ['host-variants=false', 'real-server=false'],
      ],
    );
  });

  it('runs the pack, and a package the map does not name, on every part with both jobs', () => {
    deepStrictEqual(
      [
        scopedParts('remote-extensionpack'),
        tagScopeOf('remote-wsl'),
        jobsOfTag(REPOSITORY_ROOT, tagOf('remote-extensionpack')),
      ],
      [tableParts, UNSCOPED, ['host-variants=true', 'real-server=true']],
    );
  });

  it('refuses a scope whose groups make no part, and a part that names no launch of the table', () => {
    /** The message `action` throws, or none when it returns. */
    function messageOfThrow(action: () => unknown): string | undefined {
      try {
        action();
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
      return undefined;
    }
    deepStrictEqual(
      [
        partsOfScope(tableParts, launches, {
          groups: ['genuine'],
          hostVariants: false,
          realServer: false,
        }),
        messageOfThrow(() =>
          partsOfScope(
            [{name: 'stray 1/1', launches: 'no-such-launch', minutes: 5}],
            launches,
            tagScopeOf('remote-ssh'),
          ),
        ),
      ],
      [
        'the launch groups genuine make no part',
        'the part stray 1/1 names no launch no-such-launch',
      ],
    );
  });

  it("gives a tag's parts with the lines that say why, and the release's refusal for a tag it refuses", () => {
    const matrix = matrixOfTag(REPOSITORY_ROOT, tagOf('remote-explorer'));
    deepStrictEqual(
      [
        typeof matrix === 'string' ? matrix : matrix.parts,
        typeof matrix === 'string' ? [] : matrix.lines.slice(0, 1),
        matrixOfTag(REPOSITORY_ROOT, 'remote-ssh-v9.9.9'),
        jobsOfTag(REPOSITORY_ROOT, 'remote-ssh-v9.9.9'),
      ],
      [
        scopedParts('remote-explorer'),
        [
          `${tagOf('remote-explorer')}: packages/remote-explorer runs explorer: ${String(scopedParts('remote-explorer').length)} parts (#3442)`,
        ],
        'remote-ssh-v9.9.9 names version 9.9.9, but packages/remote-ssh is at 0.1.0',
        'remote-ssh-v9.9.9 names version 9.9.9, but packages/remote-ssh is at 0.1.0',
      ],
    );
  });

  it('prints the matrix and the jobs for the step, and fails for a refused tag and a wrong use', () => {
    function runTool(...toolArguments: string[]) {
      return spawnSync(
        process.execPath,
        [path.join(REPOSITORY_ROOT, 'tools/tag-scope.ts'), ...toolArguments],
        {cwd: REPOSITORY_ROOT, encoding: 'utf8'},
      );
    }
    const matrix = runTool('--matrix', tagOf('remote-containers'));
    const jobs = runTool('--jobs', tagOf('remote-ssh'));
    const refused = runTool('--matrix', 'remote-ssh-v9.9.9');
    const wrong = runTool('--plan', tagOf('remote-ssh'));
    deepStrictEqual(
      [
        matrix.status,
        JSON.parse(matrix.stdout) as unknown,
        matrix.stderr.split('\n')[0],
        jobs.stdout,
        refused.status,
        refused.stderr,
        wrong.status,
      ],
      [
        0,
        scopedParts('remote-containers'),
        `${tagOf('remote-containers')}: packages/remote-containers runs containers: ${String(scopedParts('remote-containers').length)} parts (#3442)`,
        'host-variants=true\nreal-server=true\n',
        1,
        'tag-scope: remote-ssh-v9.9.9 names version 9.9.9, but packages/remote-ssh is at 0.1.0\n',
        2,
      ],
    );
  });

  describe("a head whose CHANGELOG still holds a ## Next release section, main's own case (ADR-0017)", () => {
    const RELEASE_TAG = 'remote-ssh-v0.1.0';
    let workspace: TemporaryWorkspace;

    before(() => {
      workspace = new TemporaryWorkspace('tag-scope-next-release');
      workspace.writeManifest('remote-ssh', {
        publisher: 'remote-oss',
        version: '0.1.0',
        displayName: 'Remote - SSH',
      });
      workspace.write(
        'packages/remote-ssh/CHANGELOG.md',
        '# Changelog\n\n## Next release\n\n- a change\n\n## 0.1.0\n\n- the first release\n',
      );
      workspace.write('tools/release-packages.json', ['remote-ssh']);
    });

    after(() => {
      workspace.remove();
    });

    it("gives the tag's jobs, which its CHANGELOG doesn't decide", () => {
      deepStrictEqual(jobsOfTag(workspace.root, RELEASE_TAG), [
        'host-variants=true',
        'real-server=true',
      ]);
    });

    it("is refused by the release, which the checks job's release-tag step runs on the tag", () => {
      deepStrictEqual(
        releaseOf(workspace.root, RELEASE_TAG),
        `${RELEASE_TAG}: packages/remote-ssh/CHANGELOG.md still has a ## Next release section; the release names it ## 0.1.0`,
      );
    });
  });
});
