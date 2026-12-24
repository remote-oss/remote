import {deepStrictEqual} from 'node:assert';
import {
  acceptanceInstallEffectsFor,
  type InstallEffects,
} from '../../src/commands/install-effects.ts';

const VARIABLE = 'RECORD';

/** Effects that note what they were asked in `calls`. */
function effectsOf(calls: string[]): InstallEffects {
  return {
    createTerminal: name => {
      calls.push(`real create ${name}`);
      return {
        show: () => {
          calls.push('real show');
        },
        sendText: text => {
          calls.push(`real send ${text}`);
        },
      };
    },
    openExternal: link => {
      calls.push(`real open ${link}`);
      return Promise.resolve(true);
    },
  };
}

describe('the install effects of an acceptance run (card #5666)', () => {
  it('without the variable, or with it empty, the effects are the real ones', () => {
    const calls: string[] = [];
    const real = effectsOf(calls);
    deepStrictEqual(
      [
        acceptanceInstallEffectsFor({}, VARIABLE, real, () => undefined) ===
          real,
        acceptanceInstallEffectsFor(
          {RECORD: ''},
          VARIABLE,
          real,
          () => undefined,
        ) === real,
      ],
      [true, true],
    );
  });

  it('with the variable, the terminal is made and shown, nothing is sent and no link opens, and each step is a line of the file', async () => {
    const calls: string[] = [];
    const written: Array<[string, string]> = [];
    const recording = acceptanceInstallEffectsFor(
      {RECORD: '/run/install.txt'},
      VARIABLE,
      effectsOf(calls),
      (file, text) => {
        written.push([file, text]);
      },
    );
    const terminal = recording.createTerminal('WSL');
    terminal.show();
    terminal.sendText('wsl.exe --install -d archlinux');
    await recording.openExternal('ms-windows-store://search/?query=Linux');
    deepStrictEqual(
      {calls, written},
      {
        calls: ['real create WSL', 'real show'],
        written: [
          ['/run/install.txt', 'create WSL\n'],
          ['/run/install.txt', 'show\n'],
          ['/run/install.txt', 'send wsl.exe --install -d archlinux\n'],
          ['/run/install.txt', 'open ms-windows-store://search/?query=Linux\n'],
        ],
      },
    );
  });
});
