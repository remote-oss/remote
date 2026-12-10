import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {createWslRunner} from 'lib-wsl';
import {type FakeRun, fakeWsl, utf16Output} from 'lib-wsl/testing/fake-wsl';
import type {EngineWslSettings} from '../../src/engine/engine-host-of.ts';
import {distroRefusalOf, offeredKind} from '../../src/open/distro-refusal.ts';
import {linesOf} from './reopen.fixture.ts';

const NEVER = new AbortController().signal;
const FOLDER = 'c:\\work\\app';
const SHARE = '\\\\wsl$\\Debian\\home\\u\\app';
const LISTS: FakeRun = {
  kind: 'exits',
  stdout: utf16Output(
    [
      '  NAME            STATE           VERSION',
      '* Ubuntu-24.04    Running         2',
      '  Debian          Stopped         2',
    ].join('\r\n'),
  ),
  status: 0,
};
const NO_DEFAULT: FakeRun = {
  kind: 'exits',
  stdout: utf16Output(
    [
      '  NAME            STATE           VERSION',
      '  Debian          Stopped         2',
    ].join('\r\n'),
  ),
  status: 0,
};

/** Marks a translated text, so a row sees which texts went through the translation. */
function marked(template: string): string {
  return `T:${template}`;
}

/** The failure for `folder` under `settings` on `platform` over a `wsl.exe` that behaves as `behaviour`, and how many processes it started. */
async function refusalFor(
  folder: string,
  settings: EngineWslSettings,
  behaviour: FakeRun,
  platform = 'win32',
): Promise<[string | undefined, number]> {
  const fake = fakeWsl(() => behaviour);
  const refusal = await distroRefusalOf(
    folder,
    {settings: () => settings, runner: createWslRunner(fake)},
    platform,
    marked,
    NEVER,
  );
  return [refusal, fake.started.length];
}

describe('the failure of a command whose WSL distro cannot be had (card #2157, F-0207 7.E7, 7.E8, BR-17)', () => {
  it('F-0207 AC-21, AC-52: a configured distro the list does not hold names the failure, the distro and the Windows folder, with only the list run', async () => {
    deepStrictEqual(
      await refusalFor(
        FOLDER,
        {executeInWSL: true, executeInWSLDistro: 'nosuch'},
        LISTS,
      ),
      [
        `T:Dev Containers could not find the folder ${FOLDER} in the WSL distro "nosuch": T:WSL has no distro of that name.`,
        1,
      ],
    );
  });

  it('F-0207 7.E8: with no distro configured the failure names no distro: WSL with no default distro, and a WSL that cannot be started', async () => {
    const settings = {executeInWSL: true, executeInWSLDistro: ''};
    deepStrictEqual(
      [
        await refusalFor(FOLDER, settings, NO_DEFAULT),
        await refusalFor(FOLDER, settings, {
          kind: 'failsToStart',
          error: {message: 'no wsl'},
        }),
      ],
      [
        [
          `T:Dev Containers could not find the folder ${FOLDER} in WSL: T:WSL has no default distro.`,
          1,
        ],
        [
          `T:Dev Containers could not find the folder ${FOLDER} in WSL: spawnFailed: no wsl`,
          1,
        ],
      ],
    );
  });

  it('F-0207 BR-17, AC-43: no failure for a registered distro, for a share folder whatever distro is configured, with executeInWSL off, off Windows, or with no WSL on this editor', async () => {
    const wrong = {executeInWSL: true, executeInWSLDistro: 'nosuch'};
    deepStrictEqual(
      [
        await refusalFor(
          FOLDER,
          {executeInWSL: true, executeInWSLDistro: 'debian'},
          LISTS,
        ),
        await refusalFor(SHARE, wrong, LISTS),
        await refusalFor(
          FOLDER,
          {executeInWSL: false, executeInWSLDistro: 'nosuch'},
          LISTS,
        ),
        await refusalFor('/w/app', wrong, LISTS, 'linux'),
        [await distroRefusalOf(FOLDER, undefined, 'win32', marked, NEVER), 0],
      ],
      [
        [undefined, 1],
        [undefined, 1],
        [undefined, 0],
        [undefined, 0],
        [undefined, 0],
      ],
    );
  });

  it('F-0207 AC-42: the reopen notification offers no configuration of a folder whose distro cannot be had, and says why in the log; a folder with no configuration looks up nothing', async () => {
    const sink = new MemorySink();
    const logger = createLogger(sink, {minimumLevel: () => 'info'});
    const lookups: string[] = [];
    /** A lookup that answers `answer` and records that it ran. */
    function lookup(answer: string | undefined) {
      return () => {
        lookups.push(answer ?? 'none');
        return Promise.resolve(answer);
      };
    }
    deepStrictEqual(
      [
        await offeredKind('none', lookup('refused'), logger),
        await offeredKind('folder', lookup('refused'), logger),
        await offeredKind('external', lookup(undefined), logger),
        lookups,
        linesOf(sink),
      ],
      [
        'none',
        'none',
        'external',
        ['refused', 'none'],
        ['info: no reopen notification: refused'],
      ],
    );
  });
});
