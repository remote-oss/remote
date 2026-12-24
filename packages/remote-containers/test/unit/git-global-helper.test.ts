import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {setGlobalHelper} from '../../src/personalization/git-global-helper.ts';
import {endingChannel} from './ending-channel.fixture.ts';
import {
  addToolTo,
  CONTAINER_VARIABLES,
  setVariable,
} from './container-tools.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const NEVER = new AbortController().signal;

const HELPER = "!'/usr/local/share/remote-oss/git-credential-n1.sh'";

describe('the global Git credential helper (card containers-181, F-1002)', () => {
  describeHostScriptRuns('run by a real shell and a real Git', () => {
    let folder = '';
    let remote = '';
    const saved = new Map<string, string | undefined>();

    /** Puts a program named `name` among the container's tools, as the real one found on this machine. */
    function addTool(name: string): void {
      addToolTo(path.join(folder, 'tools'), name);
    }

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'git-global-'));
      remote = path.join(folder, 'remote');
      mkdirSync(remote);
      mkdirSync(path.join(folder, 'tools'));
      for (const name of ['sh', 'git']) {
        addTool(name);
      }
      for (const name of CONTAINER_VARIABLES) {
        saved.set(name, process.env[name]);
      }
      setVariable('PATH', path.join(folder, 'tools'));
      setVariable('HOME', remote);
      setVariable('GIT_CONFIG_GLOBAL', undefined);
      setVariable('XDG_CONFIG_HOME', undefined);
      setVariable('GIT_CONFIG_NOSYSTEM', '1');
    });

    afterEach(() => {
      for (const name of CONTAINER_VARIABLES) {
        setVariable(name, saved.get(name));
      }
      chmodSync(remote, 0o755);
      rmSync(folder, {recursive: true, force: true});
    });

    function setHelper(containerXdgHome?: string) {
      return setGlobalHelper(
        localChannel({identity: 'here', platform: 'linux'}),
        {helper: HELPER, containerXdgHome},
        NEVER,
      );
    }

    function textOf(...parts: string[]): string | undefined {
      const file = path.join(remote, ...parts);
      return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    }

    const HELPER_LINE = `\thelper = ${HELPER}\n`;

    it('F-1002 5.3, BR-5 (c181-global-helper): with no Git file at all, the global file is made with only the helper, mode 644', async () => {
      const outcome = await setHelper();
      deepStrictEqual(
        [
          outcome,
          textOf('.gitconfig'),
          (statSync(path.join(remote, '.gitconfig')).mode & 0o777).toString(8),
          textOf('.config', 'git', 'config'),
        ],
        [{kind: 'set'}, `[credential]\n${HELPER_LINE}`, '644', undefined],
      );
    });

    it('F-1002 BR-3 (c181-global-helper): earlier helper lines are replaced by one, another key of the section and a URL-scoped helper stay, and the rest of the file is as it was', async () => {
      writeFileSync(
        path.join(remote, '.gitconfig'),
        '[user]\n\tname = A\n[credential]\n\thelper = store\n\tusername = me\n\thelper = cache\n[credential "https://x.example"]\n\thelper = other\n',
      );
      await setHelper();
      const text = textOf('.gitconfig') ?? '';
      deepStrictEqual(
        [
          text.match(/^\thelper = /gmu)?.length,
          text.includes('\tusername = me\n'),
          text.includes('[user]\n\tname = A\n'),
          text.includes('[credential "https://x.example"]\n\thelper = other\n'),
          text.includes(HELPER_LINE),
          text.includes('helper = store') || text.includes('helper = cache'),
        ],
        [2, true, true, true, true, false],
      );
    });

    it('F-1002 BR-20 (c181-global-helper): GIT_CONFIG_GLOBAL of the container is the file written, made when it is not there, and the home’s own file is left alone', async () => {
      setVariable('GIT_CONFIG_GLOBAL', path.join(remote, 'named', 'config'));
      mkdirSync(path.join(remote, 'named'));
      writeFileSync(path.join(remote, '.gitconfig'), '# mine\n');
      const outcome = await setHelper();
      deepStrictEqual(
        [outcome, textOf('named', 'config'), textOf('.gitconfig')],
        [{kind: 'set'}, `[credential]\n${HELPER_LINE}`, '# mine\n'],
      );
    });

    it('F-1002 6.12 (c181-global-helper): with only the XDG file there, the helper goes into it, under the container’s XDG_CONFIG_HOME when the configuration gives one', async () => {
      mkdirSync(path.join(remote, 'xdgc', 'git'), {recursive: true});
      writeFileSync(path.join(remote, 'xdgc', 'git', 'config'), '# x\n');
      const outcome = await setHelper(path.join(remote, 'xdgc'));
      deepStrictEqual(
        [outcome, textOf('xdgc', 'git', 'config'), textOf('.gitconfig')],
        [{kind: 'set'}, `# x\n[credential]\n${HELPER_LINE}`, undefined],
      );
    });

    it('F-1002 5.3 (c181-global-helper): a container without git is left as it is, and the step ends well', async () => {
      rmSync(path.join(folder, 'tools', 'git'));
      const outcome = await setHelper();
      deepStrictEqual(
        [outcome, textOf('.gitconfig')],
        [{kind: 'set'}, undefined],
      );
    });

    it('F-1002 7.E4 (c181-global-helper): a global file that can’t be written ends the step as failed, with what Git said', async () => {
      mkdirSync(path.join(remote, '.gitconfig'));
      const outcome = await setHelper();
      deepStrictEqual(
        [
          outcome.kind,
          outcome.kind === 'failed' &&
            outcome.detail.startsWith(
              'the global credential helper was not set (exit ',
            ),
        ],
        ['failed', true],
      );
    });
  });

  it('F-1002 7.E4 (c181-global-helper): a channel that fails, or a script that ends with a failing status, is a failed step with its detail', async () => {
    const gone = {
      kind: 'fail' as const,
      failure: {kind: 'channelClosed' as const, detail: 'gone'},
    };
    const outcomes = [];
    for (const channel of [
      endingChannel(gone),
      endingChannel({kind: 'exit', status: 5}, ['fatal: nope']),
      endingChannel({kind: 'exit', status: 6}),
    ]) {
      outcomes.push(
        await setGlobalHelper(
          channel,
          {helper: HELPER, containerXdgHome: undefined},
          NEVER,
        ),
      );
    }
    deepStrictEqual(outcomes, [
      {kind: 'failed', detail: 'gone'},
      {
        kind: 'failed',
        detail:
          'the global credential helper was not set (exit 5: fatal: nope)',
      },
      {
        kind: 'failed',
        detail: 'the global credential helper was not set (exit 6)',
      },
    ]);
  });
});
