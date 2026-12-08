/**
 * @fileoverview What the rows of F-1003 share: a folder whose container has the OpenSSH client, a window reopened in
 * it, and what a terminal of that window prints for a command.
 */

import {execFile} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  devContainerFolder,
  devContainersOf,
  inWindow,
  reopenInContainer,
  terminalBuffer,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {typeInTerminal} from '../windows/renderer.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';

const execFileAsync = promisify(execFile);

/** The path a relay socket has in a container: `/tmp/remote-oss-<random>/ssh-agent.sock`. */
export const RELAY_PATH = /^\/tmp\/remote-oss-[A-Za-z0-9]+\/ssh-agent\.sock$/u;

/** The folder `<run>/<name>` whose container is the run's image with the OpenSSH client, for `ssh-add`; `configuration` is merged over its own. */
export function agentFolder(
  name: string,
  configuration: Readonly<Record<string, unknown>> = {},
): string {
  const folder = devContainerFolder(name, {
    image: undefined,
    build: {dockerfile: 'Dockerfile'},
    ...configuration,
  });
  writeFileSync(
    path.join(folder, '.devcontainer', 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN apk add --no-cache --upgrade openssh-client-default\n`,
  );
  return folder;
}

/** Opens `folder` in a window, reopens it in its container, and gives the window's name. */
export async function reopened(folder: string): Promise<string> {
  const name = await openFolderWindow(folder);
  await reopenInContainer(name);
  return name;
}

/** The one container of `folder`; it fails when the number is not one. */
export async function containerOf(folder: string): Promise<string> {
  const containers = await devContainersOf(folder);
  const [containerId] = containers;
  if (containerId === undefined || containers.length !== 1) {
    throw new Error(
      `expected one container of ${folder}, found ${String(containers.length)}`,
    );
  }
  return containerId;
}

/** A container's output of `command` as `user`, or what it failed with. */
export async function inContainer(
  containerId: string,
  user: string,
  command: string,
): Promise<string> {
  try {
    const {stdout} = await execFileAsync('docker', [
      'exec',
      '--user',
      user,
      containerId,
      'sh',
      '-c',
      command,
    ]);
    return stdout.trim();
  } catch (caught) {
    const failure = caught as {stdout?: string; stderr?: string};
    return `${failure.stdout ?? ''}${failure.stderr ?? ''}`.trim();
  }
}

/**
 * What a new terminal of window `name` prints for `command`: the lines between two markers it prints around it, with
 * the command's standard error in them. Each call opens a terminal, so it reads the shell a connect started.
 */
export async function terminalOutput(
  name: string,
  marker: string,
  command: string,
): Promise<string[]> {
  await inWindow(name, 'workbench.action.terminal.new');
  await typeInTerminal(
    name,
    `printf '${marker}-begin\\n'; { ${command}; } 2>&1; printf '${marker}-end:%s\\n' "$?"\n`,
  );
  let lines: string[] = [];
  await waitFor(
    `the output ${marker} in window ${name}`,
    async () => {
      const shown = (await terminalBuffer(name))
        .split('\n')
        .map(line => line.trim());
      const begin = shown.lastIndexOf(`${marker}-begin`);
      const end = shown.findIndex(
        (line, index) => index > begin && line.startsWith(`${marker}-end:`),
      );
      if (begin === -1 || end === -1) {
        return false;
      }
      lines = shown.slice(begin + 1, end + 1);
      return true;
    },
    90_000,
  );
  return lines;
}
