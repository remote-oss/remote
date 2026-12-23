import {deepStrictEqual} from 'node:assert';
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {inWindow, variable, waitFor} from '../windows/harness.ts';
import {
  closeIssueReporter,
  issueReporterExtensions,
} from '../windows/renderer.ts';

const DISPLAY_NAME = 'Remote Explorer';

const REPOSITORY = 'https://github.com/remote-oss/remote';

/** The addresses that name a Microsoft-owned site or the reference's issue tracker. */
const MICROSOFT_ADDRESS =
  /microsoft|aka\.ms|visualstudio\.com|vscode-remote-release/i;

/** The folder of the Remote Explorer the launch installed, as the editor holds it. */
function installedFolder(): string {
  const extensions = variable('HARNESS_EXTENSIONS_FOLDER');
  const folder = readdirSync(extensions).find(entry =>
    entry.startsWith('remote-oss.remote-explorer-'),
  );
  return path.join(extensions, folder ?? 'missing');
}

/** The web addresses that `text` holds. */
function addressesIn(text: string): string[] {
  return text.match(/https?:\/\/[^\s)>\]"'`]+/g) ?? [];
}

describe('Remote Explorer in the editor’s Issue Reporter and its installed manifest (card #2992, F-5901)', function () {
  this.timeout(180000);

  after(async () => {
    await closeIssueReporter().catch(() => undefined);
  });

  it('F-5901 AC-3 (c2992-manifest): the installed manifest names the repository and its issues, and neither it nor the README points at a Microsoft-owned address', () => {
    const folder = installedFolder();
    const text = readFileSync(path.join(folder, 'package.json'), 'utf8');
    const manifest = JSON.parse(text) as {repository: unknown; bugs: unknown};
    const readme = readFileSync(path.join(folder, 'README.md'), 'utf8');
    deepStrictEqual(
      {
        repository: manifest.repository,
        bugs: manifest.bugs,
        microsoft: [...addressesIn(text), ...addressesIn(readme)].filter(
          address => MICROSOFT_ADDRESS.test(address),
        ),
        mentions: MICROSOFT_ADDRESS.test(text),
      },
      {
        repository: {
          type: 'git',
          url: `${REPOSITORY}.git`,
          directory: 'packages/remote-explorer',
        },
        bugs: {url: `${REPOSITORY}/issues`},
        microsoft: [],
        mentions: false,
      },
    );
  });

  it('F-5901 AC-3 (c2992-report-issue): the Issue Reporter, set to report on a VS Code extension, offers Remote Explorer in its Extension selector', async () => {
    await waitFor(
      'the Issue Reporter to open',
      async () => {
        try {
          await inWindow('local', 'workbench.action.openIssueReporter');
          return true;
        } catch {
          return false;
        }
      },
      60_000,
    );
    deepStrictEqual(
      (await issueReporterExtensions()).includes(DISPLAY_NAME),
      true,
    );
  });
});
