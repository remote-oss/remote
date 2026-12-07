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
  realDockerExe,
  steerFolder,
} from '../tests/acceptance/windows/docker-exe-stand-in.ts';

/** Whether each steering file exists in `folder`, in the order delay, host, config. */
function present(folder: string): boolean[] {
  return ['delay', 'host', 'config'].map(name =>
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
    });
    seen.push(present(folder));
    steerFolder(folder, {host: undefined, delay: '2'});
    seen.push(present(folder));
    steerFolder(folder, {});
    seen.push(present(folder));
    deepStrictEqual(seen, [
      [true, true, true],
      [true, false, false],
      [false, false, false],
    ]);
  });

  it('#4635: steering writes the listing filter the stand-in gives a docker ps, and removes it when it is not named', () => {
    steerFolder(folder, {psfilter: 'label=remote-oss.c162=stale'});
    const named = existsSync(path.join(folder, 'psfilter'));
    steerFolder(folder, {});
    deepStrictEqual(
      [named, existsSync(path.join(folder, 'psfilter'))],
      [true, false],
    );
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
