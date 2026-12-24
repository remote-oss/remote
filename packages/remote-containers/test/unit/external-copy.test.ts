import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {EngineInput} from '../../src/engine/engine-host.ts';
import {bootstrapPlace} from '../../src/volumes/bootstrap-files.ts';
import {
  type CopiedFile,
  copiedExternal,
  EXTERNAL_COPY_ROOT,
  hostFilesUnder,
} from '../../src/volumes/external-copy.ts';

const EXTERNAL = {
  file: '/roots/github.com/o/r/.devcontainer/devcontainer.json',
  text: '{}',
};

/** A copy whose host holds `files` and whose container takes each write, or refuses the one named `refused`. */
function copyOf(files: CopiedFile[], refused?: string) {
  const placed: Array<[string, string, boolean]> = [];
  const asked: string[] = [];
  return {
    placed,
    asked,
    ports: {
      filesUnder: (folder: string) => {
        asked.push(folder);
        return Promise.resolve(files);
      },
      place: (file: string, localFile: string, executable: boolean) => {
        if (file.endsWith(refused ?? '\u0000')) {
          return Promise.reject(new Error(`${file} was refused`));
        }
        placed.push([file, localFile, executable]);
        return Promise.resolve();
      },
    },
  };
}

describe('the copy of an external configuration into the bootstrap container (card #6013)', () => {
  it('F-0413 6.4a (c6013-copy): the folder above the configuration’s own folder is copied file by file under the copy root, and the copy’s configuration file is given', async () => {
    const copy = copyOf([
      {
        relative: '.devcontainer/devcontainer.json',
        localFile: '/host/.devcontainer/devcontainer.json',
        executable: false,
      },
      {
        relative: '.devcontainer/build/setup.sh',
        localFile: '/host/.devcontainer/build/setup.sh',
        executable: true,
      },
      {
        relative: 'compose.yml',
        localFile: '/host/compose.yml',
        executable: false,
      },
    ]);
    deepStrictEqual(
      [await copiedExternal(copy.ports, EXTERNAL), copy.asked, copy.placed],
      [
        {file: `${EXTERNAL_COPY_ROOT}/.devcontainer/devcontainer.json`},
        ['/roots/github.com/o/r'],
        [
          [
            `${EXTERNAL_COPY_ROOT}/.devcontainer/devcontainer.json`,
            '/host/.devcontainer/devcontainer.json',
            false,
          ],
          [
            `${EXTERNAL_COPY_ROOT}/.devcontainer/build/setup.sh`,
            '/host/.devcontainer/build/setup.sh',
            true,
          ],
          [`${EXTERNAL_COPY_ROOT}/compose.yml`, '/host/compose.yml', false],
        ],
      ],
    );
  });

  it('F-0413 6.4a (c6013-copy-failed): a file the container refuses ends the copy with the reason, and nothing after it is written', async () => {
    const copy = copyOf(
      [
        {relative: 'a.txt', localFile: '/host/a.txt', executable: false},
        {relative: 'b.txt', localFile: '/host/b.txt', executable: false},
        {relative: 'c.txt', localFile: '/host/c.txt', executable: false},
      ],
      '/b.txt',
    );
    deepStrictEqual(
      [await copiedExternal(copy.ports, EXTERNAL), copy.placed.length],
      [{detail: `${EXTERNAL_COPY_ROOT}/b.txt was refused`}, 1],
    );
  });

  it('F-0413 6.4a (c6013-copy-unreadable): a folder the host cannot list ends the copy with the reason, and a rejection that is not an error is given as its text', async () => {
    deepStrictEqual(
      [
        await copiedExternal(
          {
            filesUnder: () => Promise.reject(new Error('EACCES')),
            place: () => Promise.resolve(),
          },
          EXTERNAL,
        ),
        await copiedExternal(
          {
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejection that is not an error is the case
            filesUnder: () => Promise.reject('gone'),
            place: () => Promise.resolve(),
          },
          EXTERNAL,
        ),
      ],
      [{detail: 'EACCES'}, {detail: 'gone'}],
    );
  });

  it('F-0413 6.4a (c6013-host-files): the files of a folder are listed with their relative paths in order, where they are on the host and their executable bit; folders and links are not files', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'external-copy-'));
    try {
      mkdirSync(path.join(folder, '.devcontainer', 'build'), {recursive: true});
      writeFileSync(
        path.join(folder, '.devcontainer', 'devcontainer.json'),
        '{"a": 1}',
      );
      writeFileSync(
        path.join(folder, '.devcontainer', 'build', 'run.sh'),
        '#!/bin/sh\n',
      );
      chmodSync(path.join(folder, '.devcontainer', 'build', 'run.sh'), 0o755);
      writeFileSync(path.join(folder, 'compose.yml'), 'services: {}\n');
      symlinkSync('compose.yml', path.join(folder, 'link.yml'));
      deepStrictEqual(await hostFilesUnder(folder), [
        {
          relative: '.devcontainer/build/run.sh',
          localFile: path.join(folder, '.devcontainer', 'build', 'run.sh'),
          executable: true,
        },
        {
          relative: '.devcontainer/devcontainer.json',
          localFile: path.join(folder, '.devcontainer', 'devcontainer.json'),
          executable: false,
        },
        {
          relative: 'compose.yml',
          localFile: path.join(folder, 'compose.yml'),
          executable: false,
        },
      ]);
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('F-0413 6.4a (c6013-bytes): the files of the folder arrive in the container byte for byte, a binary one and one that is not UTF-8 included, and an executable one stays executable', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'external-bytes-'));
    const container = mkdtempSync(path.join(tmpdir(), 'external-container-'));
    const contents: Record<string, Buffer> = {
      '.devcontainer/devcontainer.json': Buffer.from('{"image": "x"}'),
      '.devcontainer/logo.bin': Buffer.from([0, 255, 10, 13, 0x80, 0xfe, 0]),
      'notes.txt': Buffer.from([0x63, 0x61, 0x66, 0xe9, 0xc3, 0x28]),
      'run.sh': Buffer.from('#!/bin/sh\n'),
    };
    try {
      for (const [relative, bytes] of Object.entries(contents)) {
        mkdirSync(path.dirname(path.join(folder, relative)), {recursive: true});
        writeFileSync(path.join(folder, relative), bytes);
      }
      chmodSync(path.join(folder, 'run.sh'), 0o755);
      // The container is a folder, and the engine runs the script of `exec` on it with the input it is given.
      const ports = {
        engine: {
          run: (argv: readonly string[], input: EngineInput) => {
            const [, , , , , script = '', file = '', flag = ''] = argv;
            const outcome = spawnSync(
              '/bin/sh',
              ['-c', script, path.join(container, file), flag],
              {
                input:
                  input.kind === 'file' ? readFileSync(input.localFile) : '',
              },
            );
            return Promise.resolve({
              kind: 'ran' as const,
              status: outcome.status ?? undefined,
              stdout: '',
              stderr: '',
            });
          },
        },
        options: {cancellation: new AbortController().signal},
      };
      const copied = await copiedExternal(
        {
          filesUnder: hostFilesUnder,
          place: (file, localFile, executable) =>
            bootstrapPlace(ports, 'c1', file, localFile, executable),
        },
        {
          file: path.join(folder, '.devcontainer', 'devcontainer.json'),
          text: '',
        },
      );
      const arrived = Object.fromEntries(
        Object.keys(contents).map(relative => {
          const file = path.join(container, EXTERNAL_COPY_ROOT, relative);
          return [
            relative,
            [
              readFileSync(file).toString('hex'),
              (statSync(file).mode & 0o111) !== 0,
            ],
          ];
        }),
      );
      deepStrictEqual(
        [copied, arrived],
        [
          {file: `${EXTERNAL_COPY_ROOT}/.devcontainer/devcontainer.json`},
          Object.fromEntries(
            Object.entries(contents).map(([relative, bytes]) => [
              relative,
              [bytes.toString('hex'), relative === 'run.sh'],
            ]),
          ),
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
      rmSync(container, {recursive: true, force: true});
    }
  });
});
