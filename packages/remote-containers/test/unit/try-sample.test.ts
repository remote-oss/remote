import {deepStrictEqual} from 'node:assert';
import {
  SAMPLES,
  type SampleRow,
  sampleRows,
  trySample,
  type TrySamplePorts,
} from '../../src/volumes/try-sample.ts';

/** How a scene's ports answer. */
interface Answers {
  engineReady: boolean;
  trusted: boolean;
  /** The language picked, or none for a dismissed picker. */
  picked: string | undefined;
  /** The button pressed on the confirmation, or none for Escape. */
  answer: string | undefined;
}

const PLACEHOLDER = 'Select a sample repository to clone in a container volume';
const QUESTION = 'Do you want to continue with trying a sample Dev Container?';

/** Runs the command over ports that answer as `changes` says, and gives what it did, in order. */
async function runWith(changes: Partial<Answers> = {}): Promise<unknown[]> {
  const answers: Answers = {
    engineReady: true,
    trusted: true,
    picked: 'Go',
    answer: 'Continue',
    ...changes,
  };
  const calls: unknown[] = [];
  const ports: TrySamplePorts = {
    engineReady: () => {
      calls.push('engine');
      return Promise.resolve(answers.engineReady);
    },
    trusted: () => answers.trusted,
    pick: (rows: readonly SampleRow[], placeholder) => {
      calls.push(['pick', placeholder, rows.length]);
      return Promise.resolve(rows.find(each => each.label === answers.picked));
    },
    confirm: (message, buttons) => {
      calls.push(['confirm', message, [...buttons]]);
      return Promise.resolve(answers.answer);
    },
    clone: address => {
      calls.push(['clone', address]);
      return Promise.resolve();
    },
    translate: template => template,
  };
  await trySample(ports);
  return calls;
}

describe('Try a Dev Container Sample (card containers-158)', () => {
  it('F-0808 AC-1, BR-1: the table has the eight languages in the order of the picker, each row a label with its address as the detail, and nothing else', () => {
    deepStrictEqual(
      [sampleRows(), SAMPLES.length],
      [
        [
          {
            label: 'C++',
            detail: 'https://github.com/remote-oss/vscode-remote-try-cpp',
          },
          {
            label: 'Go',
            detail: 'https://github.com/remote-oss/vscode-remote-try-go',
          },
          {
            label: 'Java',
            detail: 'https://github.com/remote-oss/vscode-remote-try-java',
          },
          {
            label: '.NET',
            detail: 'https://github.com/remote-oss/vscode-remote-try-dotnet',
          },
          {
            label: 'Node',
            detail: 'https://github.com/remote-oss/vscode-remote-try-node',
          },
          {
            label: 'PHP',
            detail: 'https://github.com/remote-oss/vscode-remote-try-php',
          },
          {
            label: 'Python',
            detail: 'https://github.com/remote-oss/vscode-remote-try-python',
          },
          {
            label: 'Rust',
            detail: 'https://github.com/remote-oss/vscode-remote-try-rust',
          },
        ],
        8,
      ],
    );
  });

  it('F-0808 AC-1, AC-2: in a trusted window the engine is checked, the picker opens with S305 over the eight rows, and the one picked is cloned with no confirmation', async () => {
    deepStrictEqual(await runWith(), [
      'engine',
      ['pick', PLACEHOLDER, 8],
      ['clone', 'https://github.com/remote-oss/vscode-remote-try-go'],
    ]);
  });

  it('F-0808 AC-10: a picker that is left clones nothing and asks nothing more', async () => {
    deepStrictEqual(await runWith({picked: undefined}), [
      'engine',
      ['pick', PLACEHOLDER, 8],
    ]);
  });

  it('F-0808 PRE-4: an engine that is not ready ends the command before the picker', async () => {
    deepStrictEqual(await runWith({engineReady: false}), ['engine']);
  });

  it('F-0808 AC-21: in Restricted Mode the pick is followed by S131 with Continue first and Cancel, and Continue clones', async () => {
    deepStrictEqual(await runWith({trusted: false}), [
      'engine',
      ['pick', PLACEHOLDER, 8],
      ['confirm', QUESTION, ['Continue', 'Cancel']],
      ['clone', 'https://github.com/remote-oss/vscode-remote-try-go'],
    ]);
  });

  it('F-0808 AC-21: Cancel and Escape each leave the window as it was, and the answer is not remembered: the next run asks again', async () => {
    deepStrictEqual(
      [
        await runWith({trusted: false, answer: 'Cancel'}),
        await runWith({trusted: false, answer: undefined}),
        await runWith({trusted: false, answer: 'Cancel'}),
      ].map((calls): unknown[] =>
        calls.map((call): unknown => (Array.isArray(call) ? call[0] : call)),
      ),
      [
        ['engine', 'pick', 'confirm'],
        ['engine', 'pick', 'confirm'],
        ['engine', 'pick', 'confirm'],
      ],
    );
  });
});
