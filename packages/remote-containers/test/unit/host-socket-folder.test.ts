import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  checkedSocketFolderOf,
  socketCheckedOn,
} from '../../src/shutdown/host-socket-folder.ts';
import {localHostChannel} from './local-host-channel.fixture.ts';

const NEVER = new AbortController().signal;
const CHANNEL = localHostChannel({PATH: process.env.PATH ?? '/usr/bin:/bin'});

describe('the checked folder of the shutdown helper’s socket on an SSH host (card containers-175)', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'socket-folder-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('F-0417 BR-13: a runtime folder the host names is the folder when it is a directory of the user alone', async () => {
    const runtime = path.join(folder, 'run');
    mkdirSync(runtime, {mode: 0o700});
    chmodSync(runtime, 0o700);
    deepStrictEqual(
      await checkedSocketFolderOf(
        CHANNEL,
        {runtimeFolder: runtime, temporaryFolder: folder},
        NEVER,
      ),
      {kind: 'checked', folder: runtime},
    );
  });

  it('F-0417 BR-13: with no runtime folder the folder is remote-oss-<uid> under the temporary folder, made 0700', async () => {
    const made = await checkedSocketFolderOf(
      CHANNEL,
      {runtimeFolder: undefined, temporaryFolder: folder},
      NEVER,
    );
    const expected = path.join(
      folder,
      `remote-oss-${String(process.getuid?.())}`,
    );
    deepStrictEqual(
      [made, statSync(expected).mode & 0o777],
      [{kind: 'checked', folder: expected}, 0o700],
    );
  });

  it('F-0417 BR-13: a folder that others can read, or that is a link, is refused', async () => {
    const open = path.join(folder, 'open');
    mkdirSync(open);
    chmodSync(open, 0o755);
    const target = path.join(folder, 'target');
    mkdirSync(target, {mode: 0o700});
    const link = path.join(folder, 'link');
    symlinkSync(target, link);
    const outcomes = [];
    for (const runtimeFolder of [open, link]) {
      outcomes.push(
        (
          await checkedSocketFolderOf(
            CHANNEL,
            {runtimeFolder, temporaryFolder: folder},
            NEVER,
          )
        ).kind,
      );
    }
    deepStrictEqual(outcomes, ['refused', 'refused']);
  });

  it('F-0417 BR-13: a socket path that is not there yet is checked; a socket of the user is checked; a file and a link are refused', async () => {
    const socket = path.join(folder, 'live.sock');
    const server = createServer();
    await new Promise<void>(resolve => {
      server.listen(socket, resolve);
    });
    const plain = path.join(folder, 'plain.sock');
    writeFileSync(plain, '');
    const link = path.join(folder, 'link.sock');
    symlinkSync(socket, link);
    const outcomes = [];
    for (const each of [path.join(folder, 'new.sock'), socket, plain, link]) {
      outcomes.push((await socketCheckedOn(CHANNEL, each, NEVER)).kind);
    }
    await new Promise(resolve => {
      server.close(resolve);
    });
    deepStrictEqual(outcomes, ['checked', 'checked', 'refused', 'refused']);
  });
});
