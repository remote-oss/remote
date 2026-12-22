import {deepStrictEqual, throws} from 'node:assert';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  dockerExeOf,
  folderProgram,
} from '../tests/acceptance/windows/folder-wrapper.ts';
import {describePosixClientPaths} from './platform-scope.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describePosixClientPaths(
  "the folder's own recording wrapper for a relative dockerPath on Linux and macOS (card #2828)",
  () => {
    let workspace: TemporaryWorkspace;

    beforeEach(() => {
      workspace = new TemporaryWorkspace('folder-program');
    });

    afterEach(() => {
      workspace.remove();
    });

    it('writes the recording wrapper at tools/dk on Linux and macOS', () => {
      const folder = path.join(workspace.root, 'proj');
      const calls = path.join(workspace.root, 'calls');
      const folderOfDocker = path.join(workspace.root, 'bin');
      mkdirSync(folderOfDocker, {recursive: true});
      writeFileSync(path.join(folderOfDocker, 'docker'), '');
      deepStrictEqual(
        ['linux', 'darwin'].map(platform => [
          folderProgram(folder, calls, platform, folderOfDocker),
          readFileSync(path.join(folder, 'tools', 'dk'), 'utf8').startsWith(
            '#!/bin/sh\n',
          ),
          readFileSync(path.join(folder, 'tools', 'dk'), 'utf8').includes(
            `exec ${path.join(folderOfDocker, 'docker')} "$@"`,
          ),
        ]),
        [
          ['tools/dk', true, true],
          ['tools/dk', true, true],
        ],
      );
    });
  },
);

describe("the folder's own Docker program for a relative dockerPath (card #2828)", () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('folder-program');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('#3611: with no docker program on the search path the POSIX wrapper is refused, not made over a bare docker', () => {
    throws(
      () =>
        folderProgram(
          path.join(workspace.root, 'proj'),
          path.join(workspace.root, 'calls'),
          'linux',
          path.join(workspace.root, 'empty'),
        ),
      /no docker program on the search path/,
    );
  });

  it('copies the docker.exe it finds on the path as tools\\dk.exe on Windows, and records nothing', () => {
    workspace.write('bin/docker.exe', 'the docker program');
    const folder = path.join(workspace.root, 'proj');
    const calls = path.join(workspace.root, 'calls');
    deepStrictEqual(
      [
        folderProgram(
          folder,
          calls,
          'win32',
          `${path.join(workspace.root, 'none')};${path.join(workspace.root, 'bin')}`,
        ),
        readFileSync(path.join(folder, 'tools', 'dk.exe'), 'utf8'),
        existsSync(path.join(folder, 'tools', 'dk')),
      ],
      ['tools\\dk.exe', 'the docker program', false],
    );
  });

  it('fails on Windows when the path holds no docker.exe, naming the path', () => {
    throws(
      () =>
        folderProgram(
          path.join(workspace.root, 'proj'),
          path.join(workspace.root, 'calls'),
          'win32',
          'C:\\nothing',
        ),
      {message: 'no docker.exe on the PATH: C:\\nothing'},
    );
  });

  it('#4550: names the first docker.exe of the Windows path by its full path', () => {
    workspace.write('first/docker.exe', 'one');
    workspace.write('second/docker.exe', 'two');
    deepStrictEqual(
      dockerExeOf(
        `${path.join(workspace.root, 'none')};${path.join(workspace.root, 'first')};${path.join(workspace.root, 'second')}`,
      ),
      path.join(workspace.root, 'first', 'docker.exe'),
    );
  });
});
