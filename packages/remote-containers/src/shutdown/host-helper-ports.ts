/**
 * @fileoverview The three ports of a helper's client over an SSH host's exec server (brief-remote-ssh-engines §3 item
 * 6): the registry record in the host's file system, the endpoint as a connection to the helper's Unix socket there, and
 * the helper's start as a process of the host. The helper itself runs on the host and listens there; the window only
 * reaches it.
 */

import {
  type EndpointConnection,
  type EndpointPort,
  lineConnectionOver,
  type RegistryFilePort,
  type Spawner,
} from 'lib-helper';
import type {ExecConnection, ExecReadStream, ExecServer} from 'lib-server';

/** The exit status of the create script when the record's file is there already. */
const EXISTS_STATUS = 3;

/**
 * The script that creates the record's file only when it is not there: `sh -c <script> remote-oss-record <file>`, with
 * the record's text on its standard input, since the record holds the helper's nonce and the host's other users can read
 * a command line. The folder is made private, the file is written under `noclobber`, and the status tells
 * created (0), there already (3) and anything else (4).
 */
const CREATE_SCRIPT = `
umask 077
mkdir -p "\${1%/*}" || exit 4
if (set -C; cat > "$1") 2>/dev/null; then exit 0; fi
[ -e "$1" ] && exit ${String(EXISTS_STATUS)}
exit 4
`;

/** All the text of `stream`, once the host has ended it. */
export async function textOf(stream: ExecReadStream): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  const listening = stream.onDidReceiveMessage(data => {
    text += decoder.decode(data, {stream: true});
  });
  await stream.onEnd;
  listening.dispose();
  return text + decoder.decode();
}

/** The registry's file access on the host of `server`: an atomic exclusive create, a read, and a remove. */
export function execServerRegistryFiles(
  server: Pick<ExecServer, 'fs' | 'spawn'>,
): RegistryFilePort {
  return {
    createExclusive: async (path, text) => {
      const spawned = await server.spawn('sh', [
        '-c',
        CREATE_SCRIPT,
        'remote-oss-record',
        path,
      ]);
      spawned.stdin.write(new TextEncoder().encode(text));
      spawned.stdin.end();
      const {status} = await spawned.onExit;
      if (status === 0) {
        return 'created';
      }
      if (status === EXISTS_STATUS) {
        return 'exists';
      }
      throw new Error(
        `the record ${path} could not be created (${String(status)})`,
      );
    },
    read: async path => {
      try {
        return await textOf(await server.fs.read(path));
      } catch {
        return undefined;
      }
    },
    remove: async path => {
      await server.fs.rm(path).catch(() => undefined);
    },
  };
}

/** A line connection over the host's connection to the helper's socket. */
function connectionOver(connection: ExecConnection): EndpointConnection {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const {stream} = connection;
  return lineConnectionOver({
    onText: listener => {
      stream.onDidReceiveMessage(data => {
        listener(decoder.decode(data, {stream: true}));
      });
    },
    onEnd: listener => {
      void Promise.race([stream.onEnd, connection.done]).then(listener);
    },
    write: text => {
      stream.write(encoder.encode(text));
    },
    end: () => {
      stream.end();
    },
    destroy: () => {
      stream.end();
    },
  });
}

/**
 * The endpoint port on the host of `server`: a connection to the helper's socket, which rejects when nothing listens
 * there. The window never listens; the helper does, on the host. `beforeConnect` runs first, for every connection, and
 * a rejection of it is the connect's.
 */
export function execServerEndpointPort(
  server: Pick<ExecServer, 'fs'>,
  beforeConnect: (endpoint: string) => Promise<void>,
): EndpointPort {
  return {
    listen: () =>
      Promise.reject(new Error('a window does not listen for a helper')),
    connect: async endpoint => {
      await beforeConnect(endpoint);
      return connectionOver(await server.fs.connect(endpoint));
    },
  };
}

/**
 * Starts a helper on the host of `server`: the specification's command runs there with its environment. A launcher
 * starts the helper outside its own tree and exits, and the start has succeeded only when it exits with 0.
 */
export function execServerSpawner(server: Pick<ExecServer, 'spawn'>): Spawner {
  return async specification => {
    const spawned = await server.spawn(
      specification.command,
      specification.commandArguments,
      {env: specification.environment},
    );
    spawned.stdin.end();
    if (specification.waitForExit === true) {
      const {status} = await spawned.onExit;
      if (status !== 0) {
        throw new Error(
          `the helper's launcher ended with status ${String(status)}`,
        );
      }
    }
  };
}
