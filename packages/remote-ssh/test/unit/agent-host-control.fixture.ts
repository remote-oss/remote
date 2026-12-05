import type {CliMethods} from 'lib-server';

/** A host with files, as the control connection's `fs_stat` and `tail` see them. */
export interface Host {
  files: Map<string, string>;
  /** Makes `spawn` fail, with what it reports. */
  spawnFails?: boolean;
  /** Makes `fs_stat` fail, or report no size. */
  statFails?: boolean;
  sizeless?: boolean;
}

/** A control connection over `host`. */
export function controlOf(host: Host): Pick<CliMethods, 'fsStat' | 'spawn'> {
  return {
    fsStat: path => {
      if (host.statFails === true) {
        return Promise.resolve({kind: 'closed'});
      }
      const text = host.files.get(path);
      return Promise.resolve({
        kind: 'stat',
        stat: {
          exists: text !== undefined,
          size:
            text === undefined || host.sizeless === true
              ? undefined
              : Buffer.byteLength(text),
          type: text === undefined ? undefined : 'file',
        },
      });
    },
    spawn: params => {
      if (host.spawnFails === true) {
        return Promise.resolve({kind: 'closed'});
      }
      const from = Number((params.argumentList[1] ?? '+1').slice(1));
      const file = params.argumentList[2] ?? '';
      const bytes = Buffer.from(host.files.get(file) ?? '').subarray(from - 1);
      const closing: Array<() => void> = [];
      return Promise.resolve({
        kind: 'spawned',
        stdin: {
          send: () => true,
          onData: () => undefined,
          onClose: () => undefined,
          close: () => undefined,
        },
        stdout: {
          send: () => true,
          onData: listener => {
            listener(bytes);
          },
          onClose: listener => {
            closing.push(listener);
            setImmediate(listener);
          },
          close: () => undefined,
        },
        stderr: {
          send: () => true,
          onData: () => undefined,
          onClose: () => undefined,
          close: () => undefined,
        },
        exit: Promise.resolve({
          kind: 'exited',
          exit: {exitCode: 0, message: ''},
        }),
      });
    },
  };
}
