import {deepStrictEqual} from 'node:assert';
import type {PhaseName} from 'lib-authority';
import {phaseTitleOf, startTitleOf} from '../../src/connect/progress-titles.ts';

const START =
  '[Connecting to Dev Container (show log)](command:remote-containers.revealLogTerminal "Show details in terminal")';

const OTHER_PHASES: readonly PhaseName[] = [
  'initializing',
  'waitingForOtherWindow',
  'downloading',
  'downloadingLocally',
  'copyingWithScp',
  'settingUpTunnel',
  'waitingForForwarding',
];

describe('the titles of the connect progress (card containers-08)', () => {
  it('F-0104 AC-17: the start title (F-0408 3.4 S087) is the link to the log, whose command is revealLogTerminal and whose title text is Show details in terminal', () => {
    deepStrictEqual(
      startTitleOf(template => template),
      START,
    );
  });

  it('F-0503 AC-2: installing and starting the server give only their own text, which core shows after the title and a colon', () => {
    deepStrictEqual(
      [
        phaseTitleOf({name: 'installing'}, template => template),
        phaseTitleOf({name: 'startingServer'}, template => template),
      ],
      ['Installing server', 'Starting server'],
    );
  });

  it('connect-107: the opening stage of the ssh family, which this family never reports, has an empty message', () => {
    deepStrictEqual(
      phaseTitleOf({name: 'opened'}, template => template),
      '',
    );
  });

  it('containers-55: the download of the server keeps the installing text, so the suffix stays until the next stage replaces it', () => {
    deepStrictEqual(
      phaseTitleOf({name: 'serverDownloadPercent'}, template => template),
      'Installing server',
    );
  });

  it('F-0408 BR-2: every other stage gives an empty message, never the start title again', () => {
    deepStrictEqual(
      OTHER_PHASES.map(name => phaseTitleOf({name}, template => template)),
      OTHER_PHASES.map(() => ''),
    );
  });

  it('F-0503 AC-2: the stage text is translated on its own', () => {
    deepStrictEqual(
      phaseTitleOf({name: 'installing'}, template => `<${template}>`),
      '<Installing server>',
    );
  });

  it('F-0701 AC-6 (card containers-151): a clone into a volume shows S074 after the title', () => {
    deepStrictEqual(
      phaseTitleOf({name: 'cloningRepository'}, template => template),
      'Cloning Repository',
    );
  });
});
