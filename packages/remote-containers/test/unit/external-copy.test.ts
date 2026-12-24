import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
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
      place: (file: string, text: string, executable: boolean) => {
        if (file.endsWith(refused ?? '\u0000')) {
          return Promise.reject(new Error(`${file} was refused`));
        }
        placed.push([file, text, executable]);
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
        text: '{}',
        executable: false,
      },
      {
        relative: '.devcontainer/build/setup.sh',
        text: '#!/bin/sh',
        executable: true,
      },
      {relative: 'compose.yml', text: 'services: {}', executable: false},
    ]);
    deepStrictEqual(
      [await copiedExternal(copy.ports, EXTERNAL), copy.asked, copy.placed],
      [
        {file: `${EXTERNAL_COPY_ROOT}/.devcontainer/devcontainer.json`},
        ['/roots/github.com/o/r'],
        [
          [
            `${EXTERNAL_COPY_ROOT}/.devcontainer/devcontainer.json`,
            '{}',
            false,
          ],
          [
            `${EXTERNAL_COPY_ROOT}/.devcontainer/build/setup.sh`,
            '#!/bin/sh',
            true,
          ],
          [`${EXTERNAL_COPY_ROOT}/compose.yml`, 'services: {}', false],
        ],
      ],
    );
  });

  it('F-0413 6.4a (c6013-copy-failed): a file the container refuses ends the copy with the reason, and nothing after it is written', async () => {
    const copy = copyOf(
      [
        {relative: 'a.txt', text: 'a', executable: false},
        {relative: 'b.txt', text: 'b', executable: false},
        {relative: 'c.txt', text: 'c', executable: false},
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

  it('F-0413 6.4a (c6013-host-files): the files of a folder are listed with their relative paths in order, their text and their executable bit; folders and links are not files', async () => {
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
          text: '#!/bin/sh\n',
          executable: true,
        },
        {
          relative: '.devcontainer/devcontainer.json',
          text: '{"a": 1}',
          executable: false,
        },
        {relative: 'compose.yml', text: 'services: {}\n', executable: false},
      ]);
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
