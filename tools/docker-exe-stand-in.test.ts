import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  callsIn,
  endsIn,
  realDockerExe,
  recordedIn,
  steerFolder,
} from '../tests/acceptance/windows/docker-exe-stand-in.ts';

/** Whether each steering file exists in `folder`, in the order delay, host, config, silent, timed. */
function present(folder: string): boolean[] {
  return ['delay', 'host', 'config', 'silent', 'timed'].map(name =>
    existsSync(path.join(folder, name)),
  );
}

describe('the Windows docker stand-in of the Dev Containers rows (card #4111)', () => {
  let folder = '';
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'stand-in-'));
  });
  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('#4111: steering writes the files it names and removes the others', () => {
    const seen: boolean[][] = [];
    steerFolder(folder, {
      delay: '4',
      host: 'npipe:////./pipe/none',
      config: 'C:\\config',
      silent: '',
      timed: '',
    });
    seen.push(present(folder));
    steerFolder(folder, {host: undefined, delay: '2'});
    seen.push(present(folder));
    steerFolder(folder, {});
    seen.push(present(folder));
    deepStrictEqual(seen, [
      [true, true, true, true, true],
      [true, false, false, false, false],
      [false, false, false, false, false],
    ]);
  });

  it('#4111: the recorded calls are read oldest first, each with its time and its arguments, and none when there is no record', () => {
    const none = callsIn(folder);
    writeFileSync(
      path.join(folder, 'calls'),
      '1000 version --format {{json .}}\n1005 ps -a\n',
    );
    deepStrictEqual(
      {none, recorded: callsIn(folder)},
      {
        none: [],
        recorded: [
          {millis: 1000, text: 'version --format {{json .}}'},
          {millis: 1005, text: 'ps -a'},
        ],
      },
    );
  });

  it('#5699: the host record is read oldest first, each line with its time and the address the call arrived with and the one its host file held, and none when there is no record', () => {
    const none = recordedIn(folder, 'hosts');
    writeFileSync(
      path.join(folder, 'hosts'),
      '1000 arrived= file=npipe:////./pipe/missing\n1005 arrived= file=\n',
    );
    deepStrictEqual(
      {none, recorded: recordedIn(folder, 'hosts')},
      {
        none: [],
        recorded: [
          {millis: 1000, text: 'arrived= file=npipe:////./pipe/missing'},
          {millis: 1005, text: 'arrived= file='},
        ],
      },
    );
  });

  it('#5529: the end times are read oldest first, and none when no timed call was made', () => {
    const none = endsIn(folder);
    writeFileSync(path.join(folder, 'ends'), '1000 1200\n1005 1300\n');
    deepStrictEqual(
      {none, recorded: endsIn(folder)},
      {
        none: [],
        recorded: [
          {started: 1000, ended: 1200},
          {started: 1005, ended: 1300},
        ],
      },
    );
  });

  it('#4111: the real docker.exe is the first one on the search path, and a path with none fails naming it', () => {
    const first = path.join(folder, 'first');
    const second = path.join(folder, 'second');
    for (const entry of [first, second]) {
      mkdirSync(entry);
      writeFileSync(path.join(entry, 'docker.exe'), '');
    }
    const found = realDockerExe(
      `${path.join(folder, 'none')};${second};${first}`,
    );
    let failure = '';
    try {
      realDockerExe(path.join(folder, 'none'));
    } catch (caught) {
      failure = String(caught);
    }
    deepStrictEqual(
      {found, failed: failure.includes('no docker.exe on the PATH: ')},
      {found: path.join(second, 'docker.exe'), failed: true},
    );
  });
});
