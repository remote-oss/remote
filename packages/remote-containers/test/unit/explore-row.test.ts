import {deepStrictEqual} from 'node:assert';
import type {
  EngineHost,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import {
  exploreRowOf,
  plainVolumeNameOf,
  volumeNameOf,
} from '../../src/volumes/explore-row.ts';
import {
  inspectTargetOf,
  inspectWindowUriOf,
} from '../../src/volumes/inspect-volume.ts';

const VOLUME_ROW = {
  id: 'data',
  label: 'owner/repo',
  viewItem: 'uniqueDevVolume',
};

/** What the engine does when asked to inspect a volume. */
type Answer = EngineRunOutcome | Error | {refusal: string} | 'noProgram';

/** The command over recording ports; `answer` is what the engine does with the one inspect. */
function scene(answer: Answer, outer?: string) {
  const events: string[] = [];
  const engine: EngineHost = {
    run: argv => {
      events.push(`run ${argv.join(' ')}`);
      if (answer instanceof Error) {
        return Promise.reject(answer);
      }
      if ('refusal' in (answer as object)) {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
        return Promise.reject((answer as {refusal: string}).refusal);
      }
      return Promise.resolve(answer as EngineRunOutcome);
    },
    spawn: () => Promise.reject(new Error('the command never spawns')),
  };
  const command = exploreRowOf({
    engine: () => (answer === 'noProgram' ? undefined : engine),
    pinned: () => Promise.resolve({context: 'work'}),
    outer: () => outer,
    reload: address => {
      events.push(`reload ${address}`);
      return Promise.resolve();
    },
    refresh: () => {
      events.push('refresh');
      return Promise.resolve();
    },
    report: line => {
      events.push(`report ${line}`);
    },
    cancellation: new AbortController().signal,
  });
  return {command, events};
}

const FOUND: EngineRunOutcome = {
  kind: 'ran',
  status: 0,
  stdout: '[]',
  stderr: '',
};

describe('Explore in Dev Container on a Dev Volumes row (card #3830)', () => {
  it('F-0705 AC-10: the row’s volume is inspected once and its explore window opened, with no picker and no refresh', async () => {
    const {command, events} = scene(FOUND);
    await command(VOLUME_ROW);
    deepStrictEqual(events, [
      'run volume inspect data',
      `reload ${inspectWindowUriOf(inspectTargetOf('data', {context: 'work'}))}`,
    ]);
  });

  it('F-0705 AC-26: in an SSH window the explore window’s address ends in the window’s own authority, so the editor resolves that hop first', async () => {
    const {command, events} = scene(FOUND, 'ssh-remote+engine-host');
    await command(VOLUME_ROW);
    deepStrictEqual(events, [
      'run volume inspect data',
      `reload ${inspectWindowUriOf(inspectTargetOf('data', {context: 'work'}), 'ssh-remote+engine-host')}`,
    ]);
  });

  it('F-0705 AC-23: a volume the engine no longer has shows nothing: one log line, a refresh of the view, and no window', async () => {
    const {command, events} = scene({
      kind: 'ran',
      status: 1,
      stdout: '',
      stderr: 'Error: No such volume: data\n',
    });
    await command(VOLUME_ROW);
    deepStrictEqual(events, [
      'run volume inspect data',
      'report the volume data was not explored: docker volume inspect ended with 1: Error: No such volume: data',
      'refresh',
    ]);
  });

  it('F-0705 AC-22: an engine that cannot start, one that throws and no Docker program each show nothing: one log line, a refresh, and no window', async () => {
    const started = scene({kind: 'failed', detail: 'spawn docker ENOENT'});
    const thrown = scene(new Error('the daemon went away'));
    const none = scene('noProgram');
    await Promise.all(
      [started, thrown, none].map(each => each.command(VOLUME_ROW)),
    );
    deepStrictEqual(
      [started.events, thrown.events, none.events],
      [
        [
          'run volume inspect data',
          'report the volume data was not explored: spawn docker ENOENT',
          'refresh',
        ],
        [
          'run volume inspect data',
          'report the volume data was not explored: the daemon went away',
          'refresh',
        ],
        [
          'report the volume data was not explored: no Docker program is named',
          'refresh',
        ],
      ],
    );
  });

  it('F-0705 AC-22: a failure that is not an Error is logged by its text', async () => {
    const {command, events} = scene({refusal: 'quota'});
    await command(VOLUME_ROW);
    deepStrictEqual(
      events[1],
      'report the volume data was not explored: quota',
    );
  });

  it('F-0705 AC-9: a dev volume row and a unique dev volume row name a volume, by their raw Docker name; no other argument does', () => {
    deepStrictEqual(
      [
        volumeNameOf({id: 'plain', label: 'plain', viewItem: 'devVolume'}),
        volumeNameOf(VOLUME_ROW),
        volumeNameOf({id: 'c1', label: 'c1', viewItem: 'container start'}),
        volumeNameOf({id: '', label: '', viewItem: 'devVolume'}),
        volumeNameOf(undefined),
        volumeNameOf('data'),
      ],
      ['plain', 'data', undefined, undefined, undefined, undefined],
    );
  });

  it('F-0705 AC-10: a call without a volume row does nothing at all', async () => {
    const {command, events} = scene(FOUND);
    await command({id: 'c1', label: 'c1', viewItem: 'container'});
    await command(undefined);
    deepStrictEqual(events, []);
  });
});

describe('the volume of a plain Dev Volumes row (card #6097, F-0904 AC-4)', () => {
  it('F-0904 AC-4 (c6097-plain-row): a devVolume row, alone or among other tokens, names its volume, and a unique volume’s row, a container row and no row do not', () => {
    deepStrictEqual(
      [
        plainVolumeNameOf({id: 'plain', label: 'plain', viewItem: 'devVolume'}),
        plainVolumeNameOf({
          id: 'plain',
          label: 'plain',
          viewItem: 'devVolume other',
        }),
        plainVolumeNameOf(VOLUME_ROW),
        plainVolumeNameOf({id: 'c1', label: 'c1', viewItem: 'container'}),
        plainVolumeNameOf(undefined),
      ],
      ['plain', 'plain', undefined, undefined, undefined],
    );
  });
});
