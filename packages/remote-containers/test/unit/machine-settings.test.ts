import {deepStrictEqual} from 'node:assert';
import {
  type RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {withGeneratedInstructions} from '../../src/settings/copilot-instructions.ts';
import {
  MARKED,
  channelOf,
  failing,
  reading,
  ranOf,
} from './machine-file.fixture.ts';
import {
  machineSettingsText,
  type MachineSettingsWrite,
  updateMachineSettings,
  writeMachineSettings,
} from '../../src/settings/machine-settings.ts';

const NEVER = new AbortController().signal;

const FOLDER = '/home/node/.vscodium-server';
const FILE = `${FOLDER}/data/Machine/settings.json`;
const MARKER = `${FOLDER}/data/Machine/.writeMachineSettingsMarker`;

/** An answer to the script that tells the tools on the PATH: the names of `tools`. */
function toolsOn(tools: readonly string[], status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('command -v'),
    lines: [...tools],
    ending: {kind: 'exit', status},
  };
}

/** The generated entry's text as the rows have it: the tools it was given. */
function generated(tools: readonly string[]): string {
  return `tools: ${tools.join(',')}`;
}

/** The settings the write is expected to leave, with the generated entry of `tools` last in the Copilot key. */
function withEntry(
  settings: Record<string, unknown>,
  tools: readonly string[] = [],
): Record<string, unknown> {
  return {...withGeneratedInstructions(settings, generated(tools))};
}

/** An answer to the writing script. */
function writing(status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('settings.json.part'),
    lines: [],
    ending: {kind: 'exit', status},
  };
}

/** An answer to the script that creates the marker. */
function marking(status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('.writeMachineSettingsMarker.part'),
    lines: [],
    ending: {kind: 'exit', status},
  };
}

const SETTINGS = {'remote.portsAttributes': {'3000': {label: 'App'}}};

describe('the machine settings text (card containers-73)', () => {
  it('F-1101 BR-23: an empty file gets an object with the keys', () => {
    deepStrictEqual(JSON.parse(machineSettingsText('', SETTINGS)), SETTINGS);
  });

  it('F-1101 BR-23: other keys and comments stay, and a key already there is replaced', () => {
    const text = machineSettingsText(
      '{\n  // keep\n  "editor.tabSize": 2,\n  "remote.portsAttributes": {"1": {}}\n}\n',
      SETTINGS,
    );
    deepStrictEqual(
      [text.includes('// keep'), JSON.parse(text.replace('// keep', ''))],
      [true, {'editor.tabSize': 2, ...SETTINGS}],
    );
  });

  it('F-1101 BR-23: no settings leave the text as it is', () => {
    deepStrictEqual(machineSettingsText('{ "a": 1 }', {}), '{ "a": 1 }');
  });

  it('F-0506 BR-1: no settings make an empty or blank file {}', () => {
    deepStrictEqual(
      [machineSettingsText('', {}), machineSettingsText(' \n', {})],
      ['{}', '{}'],
    );
  });
});

describe('the machine settings write, once for each server-data folder (card containers-73, #3990, #4020)', () => {
  /** What a write to `FOLDER` ends as, with the channel it ran on. */
  async function written(
    channel: RecordingChannel,
    settings: Record<string, unknown> = SETTINGS,
  ): Promise<MachineSettingsWrite> {
    return writeMachineSettings(channel, FOLDER, settings, generated, NEVER);
  }

  it('F-0506 BR-3, BR-12: a folder whose marker is there is read once and left as it is, and its PATH is not probed', async () => {
    const channel = channelOf(MARKED);
    deepStrictEqual(
      [
        await written(channel),
        channel.calls.length,
        ranOf(channel).scripts[0]?.includes(`'${MARKER}'`),
      ],
      [{kind: 'unchanged'}, 1, true],
    );
  });

  it('F-0506 BR-1, BR-7, BR-12, F-0503 AC-13: a first start with no settings writes the generated entry alone to a missing file, then makes the marker', async () => {
    const channel = channelOf(
      reading(undefined),
      toolsOn(['git', 'node']),
      writing(),
      marking(),
    );
    const outcome = await written(channel, {});
    const {scripts, texts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts[2]?.includes(`mv -f '${FILE}.part' '${FILE}'`),
        JSON.parse(texts[2] ?? ''),
        scripts[3]?.includes(`mv -f '${MARKER}.part' '${MARKER}'`),
      ],
      [{kind: 'written'}, 4, true, withEntry({}, ['git', 'node']), true],
    );
  });

  it('F-0506 BR-7, 7.E5: a file that already holds the entry and the keys is left as it is, and is marked', async () => {
    const channel = channelOf(
      reading(machineSettingsText('', withEntry(SETTINGS, ['git']))),
      toolsOn(['git']),
      marking(),
    );
    deepStrictEqual(
      [await written(channel), channel.calls.length],
      [{kind: 'unchanged'}, 3],
    );
  });

  it('F-0506 BR-7: the PATH is probed by one script under umask 022 that names each tool of the list, in its order', async () => {
    const channel = channelOf(
      reading(undefined),
      toolsOn([]),
      writing(),
      marking(),
    );
    await written(channel);
    const script = ranOf(channel).scripts[1] ?? '';
    deepStrictEqual(
      [
        script.includes('umask 022'),
        script.includes(
          'for TOOL in git curl wget ssh make gcc python3 node npm docker; do',
        ),
        script.includes('command -v "$TOOL"'),
      ],
      [true, true, true],
    );
  });

  it('F-0506 BR-1, BR-7, F-1101 BR-23: a missing file is read as empty and written in the data folder atomically under umask 022 with the keys and the entry last, and then the marker is made', async () => {
    const channel = channelOf(
      reading(undefined),
      toolsOn(['curl']),
      writing(),
      marking(),
    );
    const outcome = await written(channel);
    const runs = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        runs.scripts[0]?.includes(`'${FILE}'`),
        runs.scripts[2]?.includes(`mv -f '${FILE}.part' '${FILE}'`),
        runs.scripts[2]?.includes(`mkdir -p '${FOLDER}/data/Machine'`),
        runs.scripts[2]?.includes(`chmod 0644 '${FILE}.part'`),
        JSON.parse(runs.texts[2] ?? ''),
        runs.scripts[3]?.includes(`mv -f '${MARKER}.part' '${MARKER}'`),
        runs.scripts.every(script => script.includes('umask 022')),
      ],
      [
        {kind: 'written'},
        true,
        true,
        true,
        true,
        withEntry(SETTINGS, ['curl']),
        true,
        true,
      ],
    );
  });

  it('F-0506 BR-7, BR-11: the entry is the last of the layers’ entries, and the key stays first', async () => {
    const layers = {
      'github.copilot.chat.codeGeneration.instructions': [{text: 'one'}],
      'editor.tabSize': 2,
    };
    const channel = channelOf(
      reading(undefined),
      toolsOn([]),
      writing(),
      marking(),
    );
    await written(channel, layers);
    deepStrictEqual(JSON.parse(ranOf(channel).texts[2] ?? ''), {
      'github.copilot.chat.codeGeneration.instructions': [
        {text: 'one'},
        {text: generated([])},
      ],
      'editor.tabSize': 2,
    });
  });

  it('F-1101 BR-23: a reading that ends with a failing status is a failure, and nothing is probed, written or marked', async () => {
    const channel = channelOf(reading(undefined, 4));
    deepStrictEqual(
      [await written(channel), channel.calls.length],
      [{kind: 'failed', detail: 'settings file not read (exit 4)'}, 1],
    );
  });

  it('F-0506 BR-13, 7.E5: something other than a file where the file belongs is a failure, and nothing is probed, written or marked', async () => {
    const channel = channelOf(reading(undefined, 3));
    deepStrictEqual(
      [
        await written(channel),
        channel.calls.length,
        ranOf(channel).scripts[0]?.includes(
          `elif [ -e '${FILE}' ]; then exit 3; fi`,
        ),
      ],
      [{kind: 'failed', detail: `${FILE} is not a file`}, 1, true],
    );
  });

  it('F-0506 BR-7, BR-13: a probe that ends with a failing status fails the write, and nothing is written or marked, so the next connect tries again', async () => {
    const channel = channelOf(reading(undefined), toolsOn([], 5));
    deepStrictEqual(
      [await written(channel), channel.calls.length],
      [
        {
          kind: 'failed',
          detail: 'the tools on the PATH were not read (exit 5)',
        },
        2,
      ],
    );
  });

  it('F-0506 BR-13: a writing that ends with a failing status is a failure, and no marker is made, so the next connect tries again', async () => {
    const channel = channelOf(reading(undefined), toolsOn([]), writing(1));
    deepStrictEqual(
      [await written(channel), channel.calls.length],
      [{kind: 'failed', detail: 'settings file not written (exit 1)'}, 3],
    );
  });

  it('F-0506 BR-13: a marker that cannot be made is a failure', async () => {
    const channel = channelOf(
      reading(undefined),
      toolsOn([]),
      writing(),
      marking(1),
    );
    deepStrictEqual(await written(channel), {
      kind: 'failed',
      detail: 'settings marker not created (exit 1)',
    });
  });

  it('F-0506 BR-13: a marker that cannot be made fails the write even when the file already held the keys, as a file written by an earlier version on every connect does', async () => {
    const channel = channelOf(
      reading(machineSettingsText('', withEntry(SETTINGS))),
      toolsOn([]),
      marking(1),
    );
    deepStrictEqual(
      [await written(channel), channel.calls.length],
      [{kind: 'failed', detail: 'settings marker not created (exit 1)'}, 3],
    );
  });

  it('F-1101 BR-23, F-0506 BR-7, BR-13: a channel that fails on the reading, the probe, the writing or the marker gives its detail', async () => {
    const outcomes = [
      await written(channelOf(failing(script => script.includes('base64 <')))),
      await written(
        channelOf(
          reading(undefined),
          failing(script => script.includes('command -v')),
        ),
      ),
      await written(
        channelOf(
          reading(undefined),
          toolsOn([]),
          failing(script => script.includes('settings.json.part')),
        ),
      ),
      await written(
        channelOf(
          reading(undefined),
          toolsOn([]),
          writing(),
          failing(script =>
            script.includes('.writeMachineSettingsMarker.part'),
          ),
        ),
      ),
    ];
    deepStrictEqual(
      outcomes,
      outcomes.map(() => ({kind: 'failed', detail: 'no exec'})),
    );
  });
});

describe('the machine settings update after the declared forwards (card #4544, F-1101 AC-7)', () => {
  /** What an update of `FOLDER` ends as. */
  function updated(channel: RecordingChannel): Promise<MachineSettingsWrite> {
    return updateMachineSettings(channel, FOLDER, () => SETTINGS, NEVER);
  }

  it('F-1101 AC-7: the file is read whatever the marker says, the keys are set with the other keys and comments kept, and no marker is made', async () => {
    const channel = channelOf(
      reading('{\n  // keep\n  "editor.tabSize": 2\n}\n'),
      writing(),
    );
    const outcome = await updated(channel);
    const {scripts, texts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts[0]?.includes('.writeMachineSettingsMarker'),
        scripts[1]?.includes(`mv -f '${FILE}.part' '${FILE}'`),
        texts[1]?.includes('// keep'),
        JSON.parse((texts[1] ?? '').replace('// keep', '')),
      ],
      [
        {kind: 'written'},
        2,
        false,
        true,
        true,
        {'editor.tabSize': 2, ...SETTINGS},
      ],
    );
  });

  it('F-1101 AC-7: a missing file is written with the keys alone', async () => {
    const channel = channelOf(reading(undefined), writing());
    const outcome = await updated(channel);
    deepStrictEqual(
      [outcome, JSON.parse(ranOf(channel).texts[1] ?? '')],
      [{kind: 'written'}, SETTINGS],
    );
  });

  it('F-1101 AC-7: a file that already holds the keys is left as it is, and nothing is written', async () => {
    const channel = channelOf(reading(machineSettingsText('', SETTINGS)));
    deepStrictEqual(
      [await updated(channel), channel.calls.length],
      [{kind: 'unchanged'}, 1],
    );
  });

  it('F-1101 AC-7: a folder the reading says is marked is left as it is', async () => {
    const channel = channelOf(MARKED);
    deepStrictEqual(
      [await updated(channel), channel.calls.length],
      [{kind: 'unchanged'}, 1],
    );
  });

  it('F-1101 AC-7: a reading that fails and a writing that fails are failures with their detail', async () => {
    deepStrictEqual(
      [
        await updated(channelOf(reading(undefined, 4))),
        await updated(channelOf(reading('{}'), writing(1))),
      ],
      [
        {kind: 'failed', detail: 'settings file not read (exit 4)'},
        {kind: 'failed', detail: 'settings file not written (exit 1)'},
      ],
    );
  });

  it('F-1101 AC-7: the change is given what the file holds as a value, with comments and trailing commas read, and nothing for a missing file', async () => {
    const seen: unknown[] = [];
    for (const text of ['{\n  // keep\n  "kept": 1,\n}\n', undefined]) {
      await updateMachineSettings(
        channelOf(reading(text), writing()),
        FOLDER,
        current => {
          seen.push(current);
          return {};
        },
        NEVER,
      );
    }
    deepStrictEqual(seen, [{kept: 1}, undefined]);
  });
});
