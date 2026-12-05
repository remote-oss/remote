import {deepStrictEqual} from 'node:assert';
import {type ChannelFailure} from 'lib-host';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {reading} from './machine-file.fixture.ts';
import {
  machineSettingsText,
  writeMachineSettings,
} from '../../src/settings/machine-settings.ts';

const NEVER = new AbortController().signal;

const FOLDER = '/home/node/.vscodium-server';
const FILE = `${FOLDER}/data/Machine/settings.json`;
const MARKER = `${FOLDER}/data/Machine/.writeMachineSettingsMarker`;

/**
 * An answer to the reading script, which prints the marker's line for a marked folder, else the file's base64 as one
 * line, or nothing for a missing file.
 */
function reading(text: string | undefined, status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('base64 <'),
    lines: text === undefined ? [] : [Buffer.from(text).toString('base64')],
    ending: {kind: 'exit', status},
  };
}

/** The reading's answer for a folder whose marker is there. */
const MARKED: ScriptAnswer = {
  interpreter: 'posixShell',
  matches: script => script.includes('base64 <'),
  lines: ['marker:present'],
  ending: {kind: 'exit', status: 0},
};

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

function channelOf(...scripts: ScriptAnswer[]): RecordingChannel {
  return new RecordingChannel({identity: 'c1', platformHint: 'linux', scripts});
}

/** The scripts the channel runs, and the text the writing script was given. */
function ranOf(channel: RecordingChannel): {
  scripts: string[];
  texts: string[];
} {
  const requests = channel.calls.flatMap(call =>
    call.operation === 'runScript' ? [call.request] : [],
  );
  return {
    scripts: requests.map(request => request.script),
    texts: requests.map(request =>
      request.input.kind === 'text' ? request.input.text : '',
    ),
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

describe('the machine settings write, once for each server-data folder (card containers-73, #3990)', () => {
  it('F-0506 BR-3, BR-12: a folder whose marker is there is read once and left as it is', async () => {
    const channel = channelOf(MARKED);
    deepStrictEqual(
      [
        await writeMachineSettings(channel, FOLDER, SETTINGS, NEVER),
        channel.calls.length,
        ranOf(channel).scripts[0]?.includes(`'${MARKER}'`),
      ],
      [{kind: 'unchanged'}, 1, true],
    );
  });

  it('F-0506 BR-1, BR-12, F-0503 AC-13: a first start with no settings writes {} to a missing file, then makes the marker', async () => {
    const channel = channelOf(reading(undefined), writing(), marking());
    const outcome = await writeMachineSettings(channel, FOLDER, {}, NEVER);
    const {scripts, texts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts[1]?.includes(`mv -f '${FILE}.part' '${FILE}'`),
        texts[1],
        scripts[2]?.includes(`mv -f '${MARKER}.part' '${MARKER}'`),
      ],
      [{kind: 'written'}, 3, true, '{}', true],
    );
  });

  it('F-0506 BR-1, BR-12: a first start with no settings leaves a file that holds text as it is, and makes the marker', async () => {
    const channel = channelOf(reading('{ "a": 1 }'), marking());
    const outcome = await writeMachineSettings(channel, FOLDER, {}, NEVER);
    const {scripts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts[1]?.includes(`mv -f '${MARKER}.part' '${MARKER}'`),
      ],
      [{kind: 'unchanged'}, 2, true],
    );
  });

  it('F-0506 BR-3: a marked folder with no settings is read once and nothing is written', async () => {
    const channel = channelOf(MARKED);
    deepStrictEqual(
      [
        await writeMachineSettings(channel, FOLDER, {}, NEVER),
        channel.calls.length,
      ],
      [{kind: 'unchanged'}, 1],
    );
  });

  it('F-1101 BR-23, F-0506 BR-1: a missing file is read as empty, written in the data folder atomically under umask 022, and then the marker is made', async () => {
    const channel = channelOf(reading(undefined), writing(), marking());
    const outcome = await writeMachineSettings(
      channel,
      FOLDER,
      SETTINGS,
      NEVER,
    );
    const runs = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        runs.scripts[0]?.includes(`'${FILE}'`),
        runs.scripts[1]?.includes(`mv -f '${FILE}.part' '${FILE}'`),
        runs.scripts[1]?.includes(`mkdir -p '${FOLDER}/data/Machine'`),
        runs.scripts[1]?.includes(`chmod 0644 '${FILE}.part'`),
        JSON.parse(runs.texts[1] ?? ''),
        runs.scripts[2]?.includes(`mv -f '${MARKER}.part' '${MARKER}'`),
        runs.scripts.every(script => script.includes('umask 022')),
      ],
      [{kind: 'written'}, true, true, true, true, SETTINGS, true, true],
    );
  });

  it('F-1101 BR-23, F-0506 BR-3: a file of an unmarked folder that already holds the keys is not written again, and is marked', async () => {
    const channel = channelOf(
      reading(machineSettingsText('', SETTINGS)),
      marking(),
    );
    deepStrictEqual(
      [
        await writeMachineSettings(channel, FOLDER, SETTINGS, NEVER),
        channel.calls.length,
      ],
      [{kind: 'unchanged'}, 2],
    );
  });

  it('F-1101 BR-23: a reading that ends with a failing status is a failure, and nothing is written or marked', async () => {
    const channel = channelOf(reading(undefined, 4));
    deepStrictEqual(
      [
        await writeMachineSettings(channel, FOLDER, SETTINGS, NEVER),
        channel.calls.length,
      ],
      [{kind: 'failed', detail: 'settings file not read (exit 4)'}, 1],
    );
  });

  it('F-0506 BR-13, 7.E5: something other than a file where the file belongs is a failure, and nothing is written or marked', async () => {
    const channel = channelOf(reading(undefined, 3));
    deepStrictEqual(
      [
        await writeMachineSettings(channel, FOLDER, SETTINGS, NEVER),
        channel.calls.length,
        ranOf(channel).scripts[0]?.includes(
          `elif [ -e '${FILE}' ]; then exit 3; fi`,
        ),
      ],
      [{kind: 'failed', detail: `${FILE} is not a file`}, 1, true],
    );
  });

  it('F-0506 BR-13: a writing that ends with a failing status is a failure, and no marker is made, so the next connect tries again', async () => {
    const channel = channelOf(reading(undefined), writing(1));
    deepStrictEqual(
      [
        await writeMachineSettings(channel, FOLDER, SETTINGS, NEVER),
        channel.calls.length,
      ],
      [{kind: 'failed', detail: 'settings file not written (exit 1)'}, 2],
    );
  });

  it('F-0506 BR-13: a marker that cannot be made is a failure', async () => {
    const channel = channelOf(reading(undefined), writing(), marking(1));
    deepStrictEqual(
      await writeMachineSettings(channel, FOLDER, SETTINGS, NEVER),
      {kind: 'failed', detail: 'settings marker not created (exit 1)'},
    );
  });

  it('F-0506 BR-13: a marker that cannot be made fails the write even when the file already held the keys, as a file written by an earlier version on every connect does', async () => {
    const channel = channelOf(
      reading(machineSettingsText('', SETTINGS)),
      marking(1),
    );
    deepStrictEqual(
      [
        await writeMachineSettings(channel, FOLDER, SETTINGS, NEVER),
        channel.calls.length,
      ],
      [{kind: 'failed', detail: 'settings marker not created (exit 1)'}, 2],
    );
  });

  it('F-1101 BR-23, F-0506 BR-13: a channel that fails on the reading, the writing or the marker gives its detail', async () => {
    const failure: ChannelFailure = {kind: 'spawnFailed', detail: 'no exec'};
    function failing(matches: (script: string) => boolean): ScriptAnswer {
      return {
        interpreter: 'posixShell',
        matches,
        lines: [],
        ending: {kind: 'fail', failure},
      };
    }
    const readFails = await writeMachineSettings(
      channelOf(failing(script => script.includes('base64 <'))),
      FOLDER,
      SETTINGS,
      NEVER,
    );
    const writeFails = await writeMachineSettings(
      channelOf(
        reading(undefined),
        failing(script => script.includes('settings.json.part')),
      ),
      FOLDER,
      SETTINGS,
      NEVER,
    );
    const markFails = await writeMachineSettings(
      channelOf(
        reading(undefined),
        writing(),
        failing(script => script.includes('.writeMachineSettingsMarker.part')),
      ),
      FOLDER,
      SETTINGS,
      NEVER,
    );
    deepStrictEqual(
      [readFails, writeFails, markFails],
      [
        {kind: 'failed', detail: 'no exec'},
        {kind: 'failed', detail: 'no exec'},
        {kind: 'failed', detail: 'no exec'},
      ],
    );
  });
});
