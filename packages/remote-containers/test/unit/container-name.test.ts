import {deepStrictEqual} from 'node:assert';
import {
  askName,
  defaultNameOf,
  freeNameOf,
  type NameAnswer,
} from '../../src/authoring/container-name.ts';
import type {CatalogueTemplate} from '../../src/authoring/catalogue.ts';
import {
  BACK_BUTTON,
  type FakeOptionPicker,
  scriptedInput,
  type Step,
} from './option-picker.fixture.ts';

const NEVER = new AbortController().signal;

function templateOf(templateId: string): CatalogueTemplate {
  return {
    id: templateId,
    version: '',
    name: templateId,
    owner: '',
    options: {},
    optionalPaths: [],
  };
}

/** The name step over a fake quick input whose user plays `step`; the answer, and the screen as it was left. */
async function stepOf(
  step: Step,
  taken: readonly string[] = [],
): Promise<{answer: NameAnswer; screen: FakeOptionPicker}> {
  const input = scriptedInput([step]);
  const answer = await askName(
    {
      title: 'Select Dev Container Configuration',
      text: 'alpine',
      taken: new Set(taken),
    },
    {...input.ports, translate: template => template},
    NEVER,
  );
  const [screen] = input.pickers;
  if (screen === undefined) {
    throw new Error('no screen was made');
  }
  return {answer, screen};
}

describe('the name of a new dev container (F-0806, card #1979)', () => {
  it('F-0806 BR-1: the default is the last segment of the template’s id, lowercased, with no tag or digest', () => {
    deepStrictEqual(
      [
        'ghcr.io/devcontainers/templates/alpine',
        'ghcr.io/devcontainers/templates/typescript-node',
        'ghcr.io/Acme/templates/Anaconda:latest',
        'ghcr.io/acme/templates/x@sha256:abc',
        'plain',
      ].map(templateId => defaultNameOf(templateOf(templateId))),
      ['alpine', 'typescript-node', 'anaconda', 'x', 'plain'],
    );
  });

  it('F-0806 BR-2: a default that names a volume takes the first free -2, -3 and so on, and fills a gap', () => {
    deepStrictEqual(
      [
        [],
        ['alpine'],
        ['alpine', 'alpine-2'],
        ['alpine', 'alpine-3'],
        ['Alpine'],
      ].map(taken => freeNameOf('alpine', new Set(taken))),
      ['alpine', 'alpine-2', 'alpine-3', 'alpine-2', 'alpine'],
    );
  });

  it('F-0806 AC-2, AC-18, AC-19: the screen has the name placeholder, the title it was given, the default in the box, Back alone, and two rows with no icon whose first is focused and mirrors the text', async () => {
    let seen: unknown[] = [];
    const {screen} = await stepOf(picker => {
      seen = [
        picker.title,
        picker.placeholder,
        picker.value,
        picker.buttons,
        picker.canSelectMany,
        picker.labels(),
        picker.items.map(entry => entry.description),
        picker.items.map(entry => entry.iconPath),
        picker.activeItems.map(entry => entry.label),
      ];
      picker.type('alpine-x');
      seen.push(picker.items.map(entry => entry.description));
      picker.hide();
    });
    deepStrictEqual(
      [seen, screen.hidden],
      [
        [
          'Select Dev Container Configuration',
          'Dev container name',
          'alpine',
          [BACK_BUTTON],
          false,
          ['Create Dev Container', 'Additional Options...'],
          ['alpine', undefined],
          [undefined, undefined],
          ['Create Dev Container'],
          ['alpine-x', undefined],
        ],
        true,
      ],
    );
  });

  it('F-0806 AC-4, AC-6: Enter on the first row creates with the text of the box, and the second asks for the options with it', async () => {
    const answers = await Promise.all([
      stepOf(picker => {
        picker.type('mine');
        picker.acceptFocused();
      }),
      stepOf(picker => {
        picker.type('mine');
        picker.accept('Additional Options...');
      }),
    ]);
    deepStrictEqual(
      answers.map(each => each.answer),
      [
        {kind: 'create', name: 'mine'},
        {kind: 'additional', name: 'mine'},
      ],
    );
  });

  it('F-0806 AC-11, AC-12, AC-16: a name that can’t be used is one line that says why and is not an answer, and it goes when the text is fixed', async () => {
    const lines: string[][] = [];
    const {answer} = await stepOf(
      picker => {
        for (const text of ['alpine-2', '_a', 'é', 'a b', 'a!', 'alpine-3']) {
          picker.type(text);
          lines.push(picker.labels());
          picker.accept(picker.labels()[0] ?? '');
          picker.acceptNothing();
        }
        picker.acceptFocused();
      },
      ['alpine-2'],
    );
    deepStrictEqual(
      [lines, answer],
      [
        [
          ['A Docker volume with this name already exists.'],
          ['Only alphanumeric characters are allowed as the first character.'],
          ['Only alphanumeric characters are allowed as the first character.'],
          [
            'Only alphanumeric characters, periods, underscores and hyphens are allowed.',
          ],
          [
            'Only alphanumeric characters, periods, underscores and hyphens are allowed.',
          ],
          ['Create Dev Container', 'Additional Options...'],
        ],
        {kind: 'create', name: 'alpine-3'},
      ],
    );
  });

  it('F-0806 AC-21: an emptied box shows no line, and Enter on either row then shows the empty-name line until the text changes', async () => {
    const seen: string[][] = [];
    await stepOf(picker => {
      picker.type('');
      seen.push(picker.labels());
      picker.acceptFocused();
      seen.push(picker.labels());
      picker.type('a');
      seen.push(picker.labels());
      picker.type('');
      picker.accept('Additional Options...');
      seen.push(picker.labels());
      picker.hide();
    });
    const rows = ['Create Dev Container', 'Additional Options...'];
    deepStrictEqual(seen, [
      rows,
      ['The name cannot be empty.'],
      rows,
      ['The name cannot be empty.'],
    ]);
  });

  it('F-0806 6.7, 6.6: Back and Escape are answers of their own', async () => {
    const answers = await Promise.all([
      stepOf(picker => {
        picker.trigger(BACK_BUTTON);
      }),
      stepOf(picker => {
        picker.hide();
      }),
    ]);
    deepStrictEqual(
      answers.map(each => each.answer),
      [{kind: 'back'}, {kind: 'escape'}],
    );
  });
});
