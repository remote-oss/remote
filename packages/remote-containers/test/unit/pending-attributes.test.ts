import {deepStrictEqual} from 'node:assert';
import type {ScriptAnswer} from 'lib-host/testing/recording-channel';
import {
  clearRequireLocalPort,
  restoreRequireLocalPort,
} from '../../src/ports/pending-attributes.ts';
import {
  pendingFileOf,
  settingsFileOf,
  type MachineSettingsWrite,
} from '../../src/settings/machine-settings.ts';
import {channelOf, ranOf} from './machine-file.fixture.ts';

const NEVER = new AbortController().signal;

const FOLDER = '/home/node/.vscodium-server';
const FILE = settingsFileOf(FOLDER);
const PENDING = pendingFileOf(FOLDER);

/** The full entries of a configuration that asks for requireLocalPort. */
const FULL = {
  'remote.portsAttributes': {'3000': {label: 'App', requireLocalPort: true}},
};

/** The entries as the connect leaves them. */
const LEFT = {'remote.portsAttributes': {'3000': {label: 'App'}}};

/** An answer to a script that matches `matches`, with the lines it prints and the status it ends with. */
function answering(
  matches: (script: string) => boolean,
  lines: string[],
  status: number,
): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches,
    lines,
    ending: {kind: 'exit', status},
  };
}

/** An answer to the reading of `file`: its text, or nothing for a missing file. */
function reading(file: string, value: unknown, status = 0): ScriptAnswer {
  return answering(
    script => script.includes(`base64 < '${file}'`),
    value === undefined
      ? []
      : [Buffer.from(JSON.stringify(value)).toString('base64')],
    status,
  );
}

/** An answer to the write of `file`. */
function writing(file: string, status = 0): ScriptAnswer {
  return answering(script => script.includes(`${file}.part`), [], status);
}

/** An answer to the removal of `file`. */
function removing(file: string, status = 0): ScriptAnswer {
  return answering(script => script.includes(`rm -f '${file}'`), [], status);
}

/** What a step did: the texts written to each file, by file, and whether the record was removed. */
function didOf(channel: ReturnType<typeof channelOf>): {
  settings: unknown[];
  record: unknown[];
  removed: boolean;
} {
  const {scripts, texts} = ranOf(channel);
  function written(file: string): unknown[] {
    return scripts.flatMap((script, index) =>
      script.includes(`${file}.part`)
        ? [JSON.parse(texts[index] ?? 'null') as unknown]
        : [],
    );
  }
  return {
    settings: written(FILE),
    record: written(PENDING),
    removed: scripts.some(script => script.includes(`rm -f '${PENDING}'`)),
  };
}

/** An answer to a read of `file` that finds the marker, which no unmarked read does in practice. */
function marked(file: string): ScriptAnswer {
  return answering(
    script => script.includes(`base64 < '${file}'`),
    ['marker:present'],
    0,
  );
}

describe('the clearing and the restoring of requireLocalPort around the declared forwards (card #4544, F-1101 AC-7)', () => {
  /** What a clearing, then a restoring, end as on `channel`. */
  async function both(
    channel: ReturnType<typeof channelOf>,
  ): Promise<MachineSettingsWrite[]> {
    return [
      await clearRequireLocalPort(channel, FOLDER, NEVER),
      await restoreRequireLocalPort(channel, FOLDER, NEVER),
    ];
  }

  it('F-1101 AC-7: a record holding entries, as a first connect leaves it or an interrupted connect left it, with a file that lacks requireLocalPort, writes nothing when it clears, and the entries and a removed record when it restores', async () => {
    const channel = channelOf(
      reading(PENDING, FULL),
      reading(FILE, LEFT),
      reading(PENDING, FULL),
      reading(FILE, LEFT),
      writing(FILE),
      removing(PENDING),
    );
    const ended = await both(channel);
    deepStrictEqual(
      [ended, didOf(channel)],
      [
        [{kind: 'unchanged'}, {kind: 'written'}],
        {settings: [FULL], record: [], removed: true},
      ],
    );
  });

  it('F-1101 AC-7: a reconnect whose file holds requireLocalPort records the entries it takes out, clears them with every other attribute kept, and puts them back and removes the record when it restores', async () => {
    const channel = channelOf(
      reading(PENDING, undefined),
      reading(FILE, {'editor.tabSize': 2, ...FULL}),
      reading(FILE, {'editor.tabSize': 2, ...FULL}),
      writing(PENDING),
      writing(FILE),
      reading(PENDING, FULL),
      removing(PENDING),
    );
    const cleared = await clearRequireLocalPort(channel, FOLDER, NEVER);
    const afterClear = didOf(channel);
    const restoring = channelOf(
      reading(PENDING, FULL),
      reading(FILE, {'editor.tabSize': 2, ...LEFT}),
      writing(FILE),
      removing(PENDING),
    );
    const restored = await restoreRequireLocalPort(restoring, FOLDER, NEVER);
    deepStrictEqual(
      [cleared, afterClear, restored, didOf(restoring)],
      [
        {kind: 'written'},
        {
          settings: [{'editor.tabSize': 2, ...LEFT}],
          record: [FULL],
          removed: false,
        },
        {kind: 'written'},
        {
          settings: [{'editor.tabSize': 2, ...FULL}],
          record: [],
          removed: true,
        },
      ],
    );
  });

  it('F-1101 AC-7: a reconnect whose file the user took requireLocalPort out of, with no record, writes nothing at all', async () => {
    const channel = channelOf(
      reading(PENDING, undefined),
      reading(FILE, LEFT),
      reading(PENDING, undefined),
    );
    deepStrictEqual(
      [await both(channel), didOf(channel)],
      [
        [{kind: 'unchanged'}, {kind: 'unchanged'}],
        {settings: [], record: [], removed: false},
      ],
    );
  });

  it('F-1101 AC-7: a record that is there stands when the file holds requireLocalPort again: the file is cleared and the record is not written over', async () => {
    const earlier = {
      'remote.portsAttributes': {
        '3000': {label: 'Earlier', requireLocalPort: true},
      },
    };
    const channel = channelOf(
      reading(PENDING, earlier),
      reading(FILE, FULL),
      reading(FILE, FULL),
      writing(FILE),
    );
    deepStrictEqual(
      [await clearRequireLocalPort(channel, FOLDER, NEVER), didOf(channel)],
      [{kind: 'written'}, {settings: [LEFT], record: [], removed: false}],
    );
  });

  it('F-1101 AC-7: a record that is empty or no object is none', async () => {
    const channel = channelOf(
      {
        ...reading(PENDING, undefined),
        lines: [Buffer.from('[1]').toString('base64')],
      },
      reading(FILE, LEFT),
      reading(PENDING, undefined),
    );
    deepStrictEqual(await both(channel), [
      {kind: 'unchanged'},
      {kind: 'unchanged'},
    ]);
  });

  it('F-1101 AC-7: a reading that fails, a record that cannot be written and a removal that fails are failures with their detail, the file left as it was when the record is not there', async () => {
    deepStrictEqual(
      [
        await clearRequireLocalPort(
          channelOf(reading(PENDING, undefined, 4)),
          FOLDER,
          NEVER,
        ),
        await clearRequireLocalPort(
          channelOf(reading(PENDING, undefined), reading(FILE, undefined, 4)),
          FOLDER,
          NEVER,
        ),
        await clearRequireLocalPort(
          channelOf(
            reading(PENDING, undefined),
            reading(FILE, FULL),
            writing(PENDING, 1),
          ),
          FOLDER,
          NEVER,
        ),
        await restoreRequireLocalPort(
          channelOf(
            reading(PENDING, FULL),
            reading(FILE, LEFT),
            writing(FILE, 1),
          ),
          FOLDER,
          NEVER,
        ),
        await restoreRequireLocalPort(
          channelOf(
            reading(PENDING, FULL),
            reading(FILE, LEFT),
            writing(FILE),
            removing(PENDING, 1),
          ),
          FOLDER,
          NEVER,
        ),
      ],
      [
        {kind: 'failed', detail: 'settings file not read (exit 4)'},
        {kind: 'failed', detail: 'settings file not read (exit 4)'},
        {kind: 'failed', detail: 'pending record not written (exit 1)'},
        {kind: 'failed', detail: 'settings file not written (exit 1)'},
        {kind: 'failed', detail: `${PENDING} not removed (exit 1)`},
      ],
    );
  });

  it('F-1101 AC-7: a record or a file that reads as marked, or a file that is empty, is nothing to clear or to restore', async () => {
    deepStrictEqual(
      [
        await clearRequireLocalPort(
          channelOf(marked(PENDING), marked(FILE)),
          FOLDER,
          NEVER,
        ),
        await restoreRequireLocalPort(
          channelOf(marked(PENDING)),
          FOLDER,
          NEVER,
        ),
        await clearRequireLocalPort(
          channelOf(reading(PENDING, undefined), reading(FILE, undefined)),
          FOLDER,
          NEVER,
        ),
      ],
      [{kind: 'unchanged'}, {kind: 'unchanged'}, {kind: 'unchanged'}],
    );
  });

  it('F-1101 AC-7: a removal of the record that the channel cannot run is a failure with its detail', async () => {
    deepStrictEqual(
      await restoreRequireLocalPort(
        channelOf(reading(PENDING, FULL), reading(FILE, LEFT), writing(FILE), {
          interpreter: 'posixShell',
          matches: script => script.includes(`rm -f '${PENDING}'`),
          lines: [],
          ending: {
            kind: 'fail',
            failure: {kind: 'channelClosed', detail: 'gone'},
          },
        }),
        FOLDER,
        NEVER,
      ),
      {kind: 'failed', detail: 'gone'},
    );
  });
});
