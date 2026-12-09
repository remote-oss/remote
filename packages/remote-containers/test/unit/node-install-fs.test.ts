import {deepStrictEqual} from 'node:assert';
import {
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describePosixClientPaths} from '../../../../tools/platform-scope.ts';
import {
  nodeCandidatePorts,
  nodeLinkPorts,
  runPathProgram,
} from '../../src/cli-bin/node-install-fs.ts';

/** Runs `body` over a folder of its own that is removed after. */
async function inFolder(
  body: (folder: string) => Promise<void>,
): Promise<void> {
  const folder = mkdtempSync(path.join(tmpdir(), 'install-fs-'));
  try {
    await body(folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

describePosixClientPaths('the install command on the disk', () => {
  it('F-1201 AC-7, AC-53, AC-62: a path is a folder, another kind of entry, or missing, and a dangling link is missing', async () => {
    await inFolder(async folder => {
      mkdirSync(path.join(folder, 'bin'));
      writeFileSync(path.join(folder, 'file'), '');
      symlinkSync(path.join(folder, 'gone'), path.join(folder, 'dangling'));
      symlinkSync(path.join(folder, 'bin'), path.join(folder, 'shortcut'));
      deepStrictEqual(
        [
          await nodeCandidatePorts.kindOf(path.join(folder, 'bin')),
          await nodeCandidatePorts.kindOf(path.join(folder, 'file')),
          await nodeCandidatePorts.kindOf(path.join(folder, 'dangling')),
          await nodeCandidatePorts.kindOf(path.join(folder, 'shortcut')),
          await nodeCandidatePorts.kindOf(path.join(folder, 'missing')),
        ],
        ['folder', 'other', 'missing', 'folder', 'missing'],
      );
    });
  });

  it('F-1201 AC-62, AC-65: a folder is writable when the user can create files in it', async () => {
    await inFolder(async folder => {
      deepStrictEqual(
        [
          await nodeCandidatePorts.writable(folder),
          await nodeCandidatePorts.writable(path.join(folder, 'missing')),
        ],
        [true, false],
      );
    });
  });

  it('F-1201 AC-3, AC-4, AC-51, AC-61: a link is made once, read back, followed to exist, and only a link is removed', async () => {
    await inFolder(async folder => {
      const target = path.join(folder, 'launcher');
      const entry = path.join(folder, 'devcontainer');
      writeFileSync(target, '');
      await nodeLinkPorts.makeLink(target, entry);
      let second = 'made';
      try {
        await nodeLinkPorts.makeLink(target, entry);
      } catch (caught) {
        second = (caught as {code?: string}).code ?? 'no code';
      }
      const found = [
        readlinkSync(entry),
        await nodeLinkPorts.linkTarget(entry),
        await nodeLinkPorts.linkTarget(target),
        await nodeLinkPorts.exists(entry),
        second,
      ];
      await nodeLinkPorts.removeLink(target);
      await nodeLinkPorts.removeLink(entry);
      deepStrictEqual(
        [
          found,
          await nodeLinkPorts.exists(target),
          await nodeLinkPorts.exists(entry),
        ],
        [[target, target, undefined, true, 'EEXIST'], true, false],
      );
    });
  });
});

describe('a program of the install command', () => {
  it('F-1201 AC-25: it gets the environment it is given, and tells how it ended', async () => {
    const outcome = await runPathProgram(
      process.execPath,
      [
        '-e',
        'process.stdout.write(process.env.ONLY_HERE ?? ""); process.exit(3)',
      ],
      {ONLY_HERE: 'yes'},
    );
    deepStrictEqual(outcome, {status: 3, stdout: 'yes', stderr: ''});
  });

  it('F-1201 AC-25: a program that ends cleanly has the status 0 and what it printed', async () => {
    deepStrictEqual(
      await runPathProgram(
        process.execPath,
        ['-e', 'process.stdout.write("done")'],
        {},
      ),
      {status: 0, stdout: 'done', stderr: ''},
    );
  });

  it('F-1201 AC-12: a program that cannot start is none', async () => {
    deepStrictEqual(
      await runPathProgram(path.join(tmpdir(), 'no-such-program'), [], {}),
      undefined,
    );
  });
});
