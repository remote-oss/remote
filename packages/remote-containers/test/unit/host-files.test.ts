import {deepStrictEqual} from 'node:assert';
import {chmodSync, mkdtempSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {
  describeHostScriptRuns,
  KEEPS_MODES,
} from '../../../../tools/platform-scope.ts';
import {writeHostFile} from '../../src/exec/host-file.ts';
import {hostFiles} from '../../src/authoring/window-files.ts';

/** Runs `body` over a folder of its own and removes it after. */
async function inFolder(body: (folder: string) => Promise<void>) {
  const folder = mkdtempSync(path.join(tmpdir(), 'host-files-'));
  try {
    await body(folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

describe('the files of the machine the extension runs on (card coverage-118)', () => {
  it('coverage-118: a path is a folder, a file or missing, and exists agrees with the kind', async () => {
    await inFolder(async folder => {
      const files = hostFiles();
      const subdir = path.join(folder, 'dir');
      await files.makeFolder(subdir);
      const file = path.join(folder, 'a.txt');
      await files.write(file, new Uint8Array([1, 2, 3]));
      deepStrictEqual(
        [
          await files.kindOf(subdir),
          await files.kindOf(file),
          await files.kindOf(path.join(folder, 'none')),
          await files.exists(file),
          await files.exists(path.join(folder, 'none')),
        ],
        ['folder', 'file', 'missing', true, false],
      );
    });
  });

  it('coverage-118: a write replaces the bytes, and a read gives them back', async () => {
    await inFolder(async folder => {
      const files = hostFiles();
      const file = path.join(folder, 'bytes');
      await files.write(file, new Uint8Array([1, 2, 3]));
      await files.write(file, new Uint8Array([9]));
      deepStrictEqual([...(await files.read(file))], [9]);
    });
  });

  it('coverage-118: a listing gives each entry with its kind, a broken link is other, and an unlistable folder gives none', async () => {
    await inFolder(async folder => {
      const files = hostFiles();
      const subdir = path.join(folder, 'sub');
      await files.makeFolder(path.join(subdir, 'inner'));
      await files.write(path.join(subdir, 'one.txt'), new Uint8Array([1]));
      symlinkSync(path.join(folder, 'nowhere'), path.join(subdir, 'broken'));
      const locked = path.join(folder, 'locked');
      await files.makeFolder(locked);
      await files.write(path.join(locked, 'hidden.txt'), new Uint8Array([2]));
      chmodSync(locked, 0o111);
      try {
        const listed = (await files.list(subdir))
          .map(each => [each.name, each.kind] as const)
          .sort((left, right) => (left[0] < right[0] ? -1 : 1));
        deepStrictEqual(
          [listed, KEEPS_MODES ? await files.list(locked) : []],
          [
            [
              ['broken', 'other'],
              ['inner', 'folder'],
              ['one.txt', 'file'],
            ],
            [],
          ],
        );
      } finally {
        chmodSync(locked, 0o755);
      }
    });
  });

  it('coverage-118: a folder is made with its missing parents, and a file or a folder is removed, with no failure when it is not there', async () => {
    await inFolder(async folder => {
      const files = hostFiles();
      const nested = path.join(folder, 'a', 'b', 'c');
      await files.makeFolder(nested);
      const file = path.join(nested, 'f.txt');
      await files.write(file, new Uint8Array([1]));
      await files.removeFile(file);
      await files.removeFile(file);
      await files.removeFolder(nested);
      await files.removeFolder(nested);
      deepStrictEqual(
        [await files.kindOf(nested), await files.exists(folder)],
        ['missing', true],
      );
    });
  });

  it('coverage-118: creationProblem walks to the nearest existing ancestor, and a not-writable one gives the file system words', async () => {
    await inFolder(async folder => {
      const files = hostFiles();
      const open = path.join(folder, 'open');
      const locked = path.join(folder, 'locked');
      await files.makeFolder(open);
      await files.makeFolder(locked);
      chmodSync(locked, 0o111);
      try {
        deepStrictEqual(
          [
            await files.creationProblem(path.join(open, 'sub')),
            KEEPS_MODES
              ? await files.creationProblem(path.join(locked, 'sub'))
              : undefined,
          ],
          [
            undefined,
            KEEPS_MODES
              ? `EACCES: permission denied, access '${locked}'`
              : undefined,
          ],
        );
      } finally {
        chmodSync(locked, 0o755);
      }
    });
  });
});

describeHostScriptRuns(
  'the shared host-file writer (card containers-73)',
  () => {
    const channel = localChannel({
      identity: 'unit',
      platform: process.platform,
    });

    it('F-0506 BR-13: a folder where the file belongs refuses the write, and nothing is moved into it', async () => {
      await inFolder(async folder => {
        const files = hostFiles();
        const target = path.join(folder, 'Machine');
        const file = path.join(target, 'settings.json');
        await files.makeFolder(file);
        const written = await writeHostFile(
          channel,
          file,
          '{}',
          undefined,
          new AbortController().signal,
        );
        deepStrictEqual(
          [
            written,
            await files.list(file),
            await files.exists(path.join(target, 'settings.json.part')),
          ],
          [{kind: 'refused', status: 3}, [], false],
        );
      });
    });

    it('F-0506 BR-13: a link to a folder where the file belongs refuses the write', async () => {
      await inFolder(async folder => {
        const files = hostFiles();
        const target = path.join(folder, 'target');
        const file = path.join(folder, 'settings.json');
        await files.makeFolder(target);
        symlinkSync(target, file);
        const written = await writeHostFile(
          channel,
          file,
          '{}',
          undefined,
          new AbortController().signal,
        );
        deepStrictEqual(
          [written, await files.list(target)],
          [{kind: 'refused', status: 3}, []],
        );
      });
    });
  },
);
