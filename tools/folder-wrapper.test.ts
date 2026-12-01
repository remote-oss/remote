import {deepStrictEqual, throws} from 'node:assert';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {folderProgram} from '../tests/acceptance/windows/folder-wrapper.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe("the folder's own Docker program for a relative dockerPath (card #2828)", () => {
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
    deepStrictEqual(
      ['linux', 'darwin'].map(platform => [
        folderProgram(folder, calls, platform, ''),
        readFileSync(path.join(folder, 'tools', 'dk'), 'utf8').startsWith(
          '#!/bin/sh\n',
        ),
      ]),
      [
        ['tools/dk', true],
        ['tools/dk', true],
      ],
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
});
