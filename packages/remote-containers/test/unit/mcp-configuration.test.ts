import {deepStrictEqual} from 'node:assert';
import {
  type RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {type MachineSettingsWrite} from '../../src/settings/machine-settings.ts';
import {writeMcpConfiguration} from '../../src/settings/mcp-configuration.ts';
import {
  MARKED,
  channelOf,
  failing,
  reading,
  ranOf,
} from './machine-file.fixture.ts';

const NEVER = new AbortController().signal;

const FOLDER = '/home/node/.vscodium-server';
const FILE = `${FOLDER}/data/User/mcp.json`;
const MARKER = `${FOLDER}/data/Machine/.writeMachineMCPConfigMarker`;

const CONFIGURATION: Record<string, unknown> = {
  servers: {
    echo: {
      type: 'stdio',
      command: 'cat',
      ...Object.fromEntries([['args', ['first']]]),
    },
  },
};

/** An answer to the script that writes the MCP configuration file. */
function writing(status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('mcp.json.part'),
    lines: [],
    ending: {kind: 'exit', status},
  };
}

/** An answer to the script that creates the marker. */
function marking(status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('.writeMachineMCPConfigMarker.part'),
    lines: [],
    ending: {kind: 'exit', status},
  };
}

describe('the MCP configuration write, once for each server-data folder (card #4019, F-0506)', () => {
  /** What a write to `FOLDER` ends as, with the channel it ran on. */
  async function written(
    channel: RecordingChannel,
    configuration: Record<string, unknown> = CONFIGURATION,
  ): Promise<MachineSettingsWrite> {
    return writeMcpConfiguration(channel, FOLDER, configuration, NEVER);
  }

  it('F-0506 BR-3, BR-12: a folder whose marker is there is read once and left as it is', async () => {
    const channel = channelOf(MARKED);
    const outcome = await written(channel);
    const {scripts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts[0]?.includes(`'${FILE}'`),
        scripts[0]?.includes(`'${MARKER}'`),
      ],
      [{kind: 'unchanged'}, 1, true, true],
    );
  });

  it('F-0506 BR-1, BR-2, AC-5: a first start writes the configuration to the User file with tabs, then makes its marker in the Machine folder, in that order', async () => {
    const channel = channelOf(reading(undefined), writing(), marking());
    const outcome = await written(channel);
    const {scripts, texts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts[1]?.includes(`mv -f '${FILE}.part' '${FILE}'`),
        texts[1],
        scripts[2]?.includes(`mv -f '${MARKER}.part' '${MARKER}'`),
      ],
      [
        {kind: 'written'},
        3,
        true,
        JSON.stringify(CONFIGURATION, null, '\t'),
        true,
      ],
    );
  });

  it('F-0506 BR-4, AC-7: a configuration without keys writes no file and still makes the marker', async () => {
    const channel = channelOf(reading(undefined), marking());
    const outcome = await written(channel, {});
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

  it('F-0506 BR-3, BR-12: a file already there is kept, and the marker is made', async () => {
    const channel = channelOf(
      reading('{"servers": {"echo": {"command": "old"}}}'),
      marking(),
    );
    const outcome = await written(channel);
    const {scripts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts.some(script => script.includes('mcp.json.part')),
      ],
      [{kind: 'unchanged'}, 2, false],
    );
  });

  it('F-0506 BR-13, 7.E5: something other than a file where the file belongs is a failure, and no marker is made', async () => {
    const channel = channelOf(reading(undefined, 3));
    const outcome = await written(channel);
    const {scripts} = ranOf(channel);
    deepStrictEqual(
      [
        outcome,
        scripts.length,
        scripts.some(script =>
          script.includes('.writeMachineMCPConfigMarker.part'),
        ),
      ],
      [{kind: 'failed', detail: `${FILE} is not a file`}, 1, false],
    );
  });

  it('F-0506 BR-13: a writing that ends with a failing status is a failure, and no marker is made, so the next connect tries again', async () => {
    const channel = channelOf(reading(undefined), writing(1));
    deepStrictEqual(
      [await written(channel), channel.calls.length],
      [{kind: 'failed', detail: 'MCP configuration not written (exit 1)'}, 2],
    );
  });

  it('F-0506 BR-13: a marker that cannot be made is a failure, whether the file was written or kept', async () => {
    deepStrictEqual(
      [
        await written(channelOf(reading(undefined), writing(), marking(1))),
        await written(
          channelOf(
            reading('{"servers": {"echo": {"command": "old"}}}'),
            marking(1),
          ),
        ),
      ],
      [
        {kind: 'failed', detail: 'MCP marker not created (exit 1)'},
        {kind: 'failed', detail: 'MCP marker not created (exit 1)'},
      ],
    );
  });

  it('F-1101 BR-23, F-0506 BR-13: a channel that fails on the reading, the writing or the marker gives its detail', async () => {
    const outcomes = [
      await written(channelOf(failing(script => script.includes('base64 <')))),
      await written(
        channelOf(
          reading(undefined),
          failing(script => script.includes('mcp.json.part')),
        ),
      ),
      await written(
        channelOf(
          reading(undefined),
          writing(),
          failing(script =>
            script.includes('.writeMachineMCPConfigMarker.part'),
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
