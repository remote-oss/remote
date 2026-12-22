import {deepStrictEqual} from 'node:assert';
import {
  copilotInstructionsText,
  PATH_TOOLS,
  withGeneratedInstructions,
} from '../../src/settings/copilot-instructions.ts';

const INSTRUCTIONS = 'github.copilot.chat.codeGeneration.instructions';

describe('the generated Copilot instructions entry (card #4020, F-0506)', () => {
  it('F-0506 BR-7: the tools are the ten of the list, in its order', () => {
    deepStrictEqual(
      [...PATH_TOOLS],
      [
        'git',
        'curl',
        'wget',
        'ssh',
        'make',
        'gcc',
        'python3',
        'node',
        'npm',
        'docker',
      ],
    );
  });

  it('F-0506 AC-9: the text names the system and the tools joined with a comma and a space, and says none found when there are none', () => {
    deepStrictEqual(
      [
        copilotInstructionsText(
          'Alpine Linux v3.22',
          ['git', 'node'],
          text => text,
        ),
        copilotInstructionsText('Alpine Linux v3.22', [], text => text),
      ],
      [
        'This workspace runs in a dev container on Alpine Linux v3.22. Command-line tools on its PATH: git, node.',
        'This workspace runs in a dev container on Alpine Linux v3.22. Command-line tools on its PATH: none found.',
      ],
    );
  });

  it('F-0506 BR-7: the text goes through the translation, both its sentence and its none found', () => {
    deepStrictEqual(
      copilotInstructionsText('X', [], text => `<${text}>`),
      '<This workspace runs in a dev container on {0}. Command-line tools on its PATH: {1}.>'
        .replace('{0}', 'X')
        .replace('{1}', '<none found>'),
    );
  });

  it('F-0506 AC-9: a configuration whose layers set no instructions gets the key with the one entry, first', () => {
    deepStrictEqual(
      Object.entries(withGeneratedInstructions({'editor.tabSize': 2}, 'text')),
      [
        [INSTRUCTIONS, [{text: 'text'}]],
        ['editor.tabSize', 2],
      ],
    );
  });

  it('F-0506 BR-11: the entry is the last of the layers’ entries, and the key stays first whatever place the layers gave it', () => {
    deepStrictEqual(
      Object.entries(
        withGeneratedInstructions(
          {'editor.tabSize': 2, [INSTRUCTIONS]: [{text: 'a'}, {file: 'b'}]},
          'text',
        ),
      ),
      [
        [INSTRUCTIONS, [{text: 'a'}, {file: 'b'}, {text: 'text'}]],
        ['editor.tabSize', 2],
      ],
    );
  });

  it('F-0506 BR-7: a value of the key that is no array is replaced by the one entry', () => {
    deepStrictEqual(
      withGeneratedInstructions({[INSTRUCTIONS]: 'not a list'}, 'text'),
      {
        [INSTRUCTIONS]: [{text: 'text'}],
      },
    );
  });
});
