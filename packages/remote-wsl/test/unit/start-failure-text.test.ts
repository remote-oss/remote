import {deepStrictEqual} from 'node:assert';
import {
  type StartFailureKind,
  startFailureText,
} from '../../src/failure/start-failure-text.ts';

const KINDS: StartFailureKind[] = [
  'serverStartFailed',
  'serverStartSilent',
  'serverNodeMissing',
  'prerequisiteMissing',
  'proxyFailed',
];

/** A translation that changes nothing and fills `{0}` with the first value. */
function filled(text: string, ...values: string[]): string {
  return text.replace('{0}', values[0] ?? '');
}

const CHECK_TERMINAL = 'Check WSL terminal for more details.';

describe('the texts of the start-failure dialog (F-6208 7.E1 to 7.E4)', () => {
  it('each kind has its message, with the detail that sends the user to the WSL terminal', () => {
    deepStrictEqual(
      KINDS.map(kind => startFailureText(kind, filled, 'EADDRINUSE')),
      [
        {
          message: 'VS Code Server for WSL closed unexpectedly.',
          detail: CHECK_TERMINAL,
        },
        {
          message:
            'VS Code Server for WSL failed to start. No messages received for 90s',
          detail: CHECK_TERMINAL,
        },
        {
          message: 'Did not receive location of the remote node executable',
          detail: CHECK_TERMINAL,
        },
        {
          message: 'VS Code Server for WSL closed unexpectedly.',
          detail: CHECK_TERMINAL,
        },
        {
          message:
            'Exception while setting up the WSL server proxy: EADDRINUSE',
          detail: CHECK_TERMINAL,
        },
      ],
    );
  });

  it('a missing prerequisite keeps its cause out of the dialog', () => {
    deepStrictEqual(
      startFailureText('prerequisiteMissing', filled, 'libstdc++ missing')
        .message,
      'VS Code Server for WSL closed unexpectedly.',
    );
  });

  it('every message and detail goes through the translation', () => {
    deepStrictEqual(
      KINDS.map(kind => {
        const {message, detail} = startFailureText(kind, text => `T:${text}`);
        return [message.startsWith('T:'), detail.startsWith('T:')];
      }),
      KINDS.map(() => [true, true]),
    );
  });

  it('the proxy failure without a cause ends after the colon and the space', () => {
    deepStrictEqual(
      startFailureText('proxyFailed', filled).message,
      'Exception while setting up the WSL server proxy: ',
    );
  });
});
