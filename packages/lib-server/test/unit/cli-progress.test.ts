import {deepStrictEqual} from 'node:assert';
import {
  agentHostLogOf,
  cliServerFolderOf,
  s045EventOf,
  s045EventOfAgentHostLine,
  s045EventOfPhase,
} from '../../src/cli-control/progress.ts';
import type {TransferPhase} from '../../src/transfer/transfer.ts';

describe('the install progress from the CLI serverlog lines', () => {
  it('F-2103 5.0 step 6: the download line shows the progress', () => {
    deepStrictEqual(
      s045EventOf({
        text: 'Downloading VSCodium server -> /tmp/.tmpIropcf/68280b82',
        level: 2,
      }),
      {kind: 'show'},
    );
  });

  it('F-2103 5.0 step 6: a download line of another product shows the progress', () => {
    deepStrictEqual(
      s045EventOf({text: 'Downloading Code server -> /tmp/x', level: 2}),
      {kind: 'show'},
    );
  });

  it('F-2103 5.0 step 6: a download progress line gives its percentage', () => {
    deepStrictEqual(
      s045EventOf({
        text: 'server download progress: 2103263/88469322 (2%)',
        level: 0,
      }),
      {kind: 'percent', value: 2},
    );
  });

  it('F-2103 5.0 step 6: the last download progress line gives 100', () => {
    deepStrictEqual(
      s045EventOf({
        text: 'server download progress: 88469322/88469322 (100%)',
        level: 0,
      }),
      {kind: 'percent', value: 100},
    );
  });

  it('cli DownloadLogger: a download progress line with no total changes nothing', () => {
    deepStrictEqual(
      s045EventOf({text: 'server download progress: 512/0', level: 0}),
      undefined,
    );
  });

  it('cli DownloadLogger: a download progress line with a percentage but no closing bracket changes nothing', () => {
    deepStrictEqual(
      s045EventOf({text: 'server download progress: 5/10 (50%', level: 0}),
      undefined,
    );
  });

  it('F-2103 5.0 step 7: an inflate line holds the progress', () => {
    deepStrictEqual(
      s045EventOf({text: 'server inflate progress: 180/3581 (5%)', level: 0}),
      {kind: 'hold'},
    );
  });

  it('F-2103 5.0 step 7: the integrity line holds the progress', () => {
    deepStrictEqual(
      s045EventOf({
        text: 'Server integrity verified, version: 1.140.06729-insider / b9695 / arm64 / ',
        level: 0,
      }),
      {kind: 'hold'},
    );
  });

  it('F-2103 5.0 step 7: the setup line holds the progress', () => {
    deepStrictEqual(s045EventOf({text: 'Server setup complete', level: 1}), {
      kind: 'hold',
    });
  });

  it('F-2103 5.0 step 7: the start line holds the progress', () => {
    deepStrictEqual(s045EventOf({text: 'Starting server...', level: 2}), {
      kind: 'hold',
    });
  });

  it('V7a: the check line changes nothing', () => {
    deepStrictEqual(
      s045EventOf({
        text: 'Checking /home/harness/.vscodium-server/data/servers/Insiders-b9695/log.txt and /pid.txt for a running server...',
        level: 2,
      }),
      undefined,
    );
  });

  it('V7a: the listening line changes nothing', () => {
    deepStrictEqual(
      s045EventOf({
        text: 'Extension host agent listening on /tmp/codium-insiders-1234',
        level: 0,
      }),
      undefined,
    );
  });

  it('V7a: a line that only starts like the download line changes nothing', () => {
    deepStrictEqual(
      s045EventOf({text: 'Downloading VSCodium server', level: 2}),
      undefined,
    );
  });
});

describe("the CLI's server folder", () => {
  it('is servers/<Quality>-<commit> in its data folder, every quality but stable and exploration naming the insiders one, as the CLI reads a serve', () => {
    deepStrictEqual(
      ['stable', 'exploration', 'insider', 'insiders', 'nightly'].map(quality =>
        cliServerFolderOf('/home/u/.vscodium-server/cli', quality, 'c1'),
      ),
      [
        '/home/u/.vscodium-server/cli/servers/Stable-c1',
        '/home/u/.vscodium-server/cli/servers/Exploration-c1',
        '/home/u/.vscodium-server/cli/servers/Insiders-c1',
        '/home/u/.vscodium-server/cli/servers/Insiders-c1',
        '/home/u/.vscodium-server/cli/servers/Insiders-c1',
      ],
    );
  });
});

describe('the install progress from the stages of our own transfer (card #4013)', () => {
  it('F-2403 AC-3: the host’s download shows the progress', () => {
    deepStrictEqual(s045EventOfPhase({kind: 'downloading'}), {kind: 'show'});
  });

  it('F-2403 AC-25: the client’s download shows the progress', () => {
    deepStrictEqual(s045EventOfPhase({kind: 'downloadingLocally'}), {
      kind: 'show',
    });
  });

  it('F-2403 AC-3: a download percentage moves the progress', () => {
    deepStrictEqual(
      s045EventOfPhase({kind: 'progress', step: 'download', percent: 42}),
      {kind: 'percent', value: 42},
    );
  });

  it('F-2403 AC-4: the copy of the client’s archive keeps the progress', () => {
    deepStrictEqual(s045EventOfPhase({kind: 'copying'}), {kind: 'hold'});
  });

  it('F-2403 AC-4: the install keeps the progress', () => {
    deepStrictEqual(s045EventOfPhase({kind: 'installing'}), {kind: 'hold'});
  });

  it('F-2403 AC-4: the unpack keeps the progress, whatever its percentage', () => {
    deepStrictEqual(
      s045EventOfPhase({kind: 'progress', step: 'unpack', percent: 40}),
      {kind: 'hold'},
    );
  });

  it('F-2403 AC-3, AC-4: the stages of a whole install of the host’s own download give show, the percentages, then hold', () => {
    const phases: TransferPhase[] = [
      {kind: 'downloading'},
      {kind: 'progress', step: 'download', percent: 5},
      {kind: 'progress', step: 'download', percent: 100},
      {kind: 'installing'},
      {kind: 'progress', step: 'unpack', percent: 50},
    ];
    deepStrictEqual(phases.map(s045EventOfPhase), [
      {kind: 'show'},
      {kind: 'percent', value: 5},
      {kind: 'percent', value: 100},
      {kind: 'hold'},
      {kind: 'hold'},
    ]);
  });
});

const COMMIT = 'bed945dd42ba59f994a249b12be656908e2c0ea1';

describe('the install progress from the agent host supervisor’s log (measured on the pinned CLI)', () => {
  it('F-2403 AC-3: the line that starts the download of the connect’s commit shows the progress', () => {
    deepStrictEqual(
      s045EventOfAgentHostLine(
        `[2026-12-04 12:57:17] info Downloading server ${COMMIT}`,
        COMMIT,
      ),
      {kind: 'show'},
    );
  });

  it('F-2403 AC-3: the line that starts the download of another commit changes nothing', () => {
    deepStrictEqual(
      s045EventOfAgentHostLine(
        '[2026-12-04 12:57:17] info Downloading server b969547887c4497ab088897c3f77de0bde849b83',
        COMMIT,
      ),
      undefined,
    );
  });

  it('F-2403 AC-3: a line that counts bytes gives its percentage', () => {
    deepStrictEqual(
      s045EventOfAgentHostLine(
        '[2026-12-04 12:57:17] trace Downloading server: 2105344/90710929 (2%)',
        COMMIT,
      ),
      {kind: 'percent', value: 2},
    );
  });

  it('F-2403 AC-3: the last line that counts bytes gives 100', () => {
    deepStrictEqual(
      s045EventOfAgentHostLine(
        '[2026-12-04 12:57:18] trace Downloading server: 90710929/90710929 (100%)',
        COMMIT,
      ),
      {kind: 'percent', value: 100},
    );
  });

  it('F-2403 AC-3: a line of the supervisor of another format changes nothing', () => {
    deepStrictEqual(
      [
        '[2026-12-04 12:57:17] debug Using commit bed945dd42ba59f994a249b12be656908e2c0ea1 instead of the latest release',
        '[2026-12-04 12:57:17] trace Downloading server: 90710929/0',
        'Downloading server: 5/10 (50%)',
      ].map(text => s045EventOfAgentHostLine(text, COMMIT)),
      [undefined, undefined, undefined],
    );
  });

  it('F-2403 AC-3: the supervisor’s log is in the program’s data folder, named for the quality', () => {
    deepStrictEqual(
      agentHostLogOf('/home/dev/.server/cli', 'insider'),
      '/home/dev/.server/cli/agent-host-insider.log',
    );
  });
});
