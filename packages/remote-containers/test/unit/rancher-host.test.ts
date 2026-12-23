import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  rancherPortsOf,
  rancherPortsOver,
  type RancherHost,
  systemRancherHost,
} from '../../src/engine/rancher-host.ts';

const NEVER_ABORTED = new AbortController().signal;
const RDCTL = '/usr/local/bin/rdctl';
const MOBY = '{"containerEngine":{"name":"moby"}}';

/**
 * An `rdctl` in `folder` that prints the settings, and the `NODE_OPTIONS` its start needs. A Windows `execFile` starts
 * no script of a shebang: there the program is a copy of this node as `rdctl.exe`, and a preload that prints the
 * settings with a synchronous write and exits is what it runs before it looks for the script its first argument names.
 */
function standInOf(folder: string): {program: string; options?: string} {
  if (process.platform !== 'win32') {
    const program = path.join(folder, 'rdctl');
    writeFileSync(program, `#!/bin/sh\necho '${MOBY}'\n`);
    chmodSync(program, 0o755);
    return {program};
  }
  const preload = path.join(folder, 'rdctl-preload.cjs');
  writeFileSync(
    preload,
    `require('node:fs').writeSync(1, ${JSON.stringify(MOBY)});\nprocess.exit(0);\n`,
  );
  const program = path.join(folder, 'rdctl.exe');
  copyFileSync(process.execPath, program);
  return {program, options: `--require=${JSON.stringify(preload)}`};
}

/** A host whose files are `files`, whose `rdctl list-settings` prints `listing`, and that records every run and start. */
function hostOf(options: {
  platform?: string;
  files?: Record<string, string>;
  listing?: string;
  path?: string;
}) {
  const record: string[] = [];
  const files = options.files ?? {};
  const host: RancherHost = {
    platform: options.platform ?? 'darwin',
    environment: {PATH: options.path ?? '/usr/local/bin:/usr/bin'},
    home: '/Users/u',
    exists: file => Promise.resolve(file in files),
    read: file => Promise.resolve(files[file]),
    run: (file, parameters) => {
      record.push(`run ${file} ${parameters.join(' ')}`);
      return Promise.resolve(options.listing);
    },
    startDetached: (file, parameters) => {
      record.push(`start ${file} ${parameters.join(' ')}`);
      return Promise.resolve();
    },
  };
  return {host, record};
}

describe('Rancher Desktop over child processes (card #5624, F-0202 6.4)', () => {
  it('F-0202 AC-65: a host with no start table has no ports, and the ones of a host with one wait as its Docker Desktop does', () => {
    deepStrictEqual(
      [
        rancherPortsOver(hostOf({platform: 'freebsd'}).host),
        rancherPortsOver(hostOf({platform: 'win32'}).host)?.schedule
          .recheckIntervalMilliseconds,
        rancherPortsOf('freebsd', {}, '/home/u'),
      ],
      [undefined, 5000, undefined],
    );
  });

  it('F-0202 AC-66: rdctl is installed when a folder of the PATH holds it, or the installer’s place does, and not otherwise', async () => {
    const seen: unknown[] = [];
    for (const [files, platform, searchPath] of [
      [{[RDCTL]: ''}, 'darwin', '/usr/local/bin'],
      [
        {
          '/Applications/Rancher Desktop.app/Contents/Resources/resources/darwin/bin/rdctl':
            '',
        },
        'darwin',
        '/usr/bin',
      ],
      [{}, 'darwin', '/usr/bin'],
      [{'C:\\Tools\\rdctl.exe': ''}, 'win32', 'C:\\Tools;C:\\Windows'],
      [{}, 'win32', ''],
    ] as const) {
      const {host} = hostOf({files, platform, path: searchPath});
      seen.push(await rancherPortsOver(host)?.installed());
    }
    deepStrictEqual(seen, [true, true, false, true, false]);
  });

  it('F-0202 AC-65: running says whether rdctl list-settings answers, and rdctl that is not there does not', async () => {
    const answering = hostOf({files: {[RDCTL]: ''}, listing: MOBY});
    const silent = hostOf({files: {[RDCTL]: ''}});
    const missing = hostOf({listing: MOBY});
    deepStrictEqual(
      [
        await rancherPortsOver(answering.host)?.running(),
        await rancherPortsOver(silent.host)?.running(),
        await rancherPortsOver(missing.host)?.running(),
      ],
      [true, false, false],
    );
  });

  it('F-0202 AC-65, AC-67: the mode is what rdctl list-settings says, else what the settings file says, and no mode when neither does', async () => {
    const file = '/Users/u/Library/Preferences/rancher-desktop/settings.json';
    const live = hostOf({
      files: {[RDCTL]: '', [file]: '{"containerEngine":{"name":"containerd"}}'},
      listing: MOBY,
    });
    const stopped = hostOf({
      files: {[RDCTL]: '', [file]: '{"containerEngine":{"name":"containerd"}}'},
    });
    const none = hostOf({files: {[RDCTL]: ''}});
    const noFolder = hostOf({platform: 'win32', files: {}});
    deepStrictEqual(
      [
        await rancherPortsOver(live.host)?.mode(NEVER_ABORTED),
        await rancherPortsOver(stopped.host)?.mode(NEVER_ABORTED),
        await rancherPortsOver(none.host)?.mode(NEVER_ABORTED),
        await rancherPortsOver(noFolder.host)?.mode(NEVER_ABORTED),
      ],
      ['moby', 'containerd', undefined, undefined],
    );
  });

  it('F-0202 AC-65, AC-67: the only commands run are rdctl list-settings and rdctl start, whatever the ports are asked', async () => {
    const {host, record} = hostOf({files: {[RDCTL]: ''}, listing: MOBY});
    const ports = rancherPortsOver(host);
    await ports?.installed();
    await ports?.running();
    await ports?.mode(NEVER_ABORTED);
    await ports?.start();
    deepStrictEqual(
      [...new Set(record)],
      [`run ${RDCTL} list-settings`, `start ${RDCTL} start`],
    );
  });

  it('F-0202 AC-65: a start with no rdctl runs nothing', async () => {
    const {host, record} = hostOf({});
    await rancherPortsOver(host)?.start();
    deepStrictEqual(record, []);
  });

  it('F-0202 AC-65: on the machine, a file that is not there is not installed and not read, and a program that cannot be run or started is no failure', async () => {
    const host = systemRancherHost('linux', {PATH: '/nonexistent'}, '/home/u');
    const missing = path.join(tmpdir(), 'rancher-missing', 'rdctl');
    const exists = await host.exists(missing);
    const read = await host.read(missing);
    const run = await host.run(missing, ['list-settings'], NEVER_ABORTED);
    await host.startDetached(missing, ['start']);
    deepStrictEqual([exists, read, run], [false, undefined, undefined]);
  });

  it('F-0202 AC-65: on the machine, an rdctl that prints the settings gives them, and one that is started detached is started', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'rancher-host-'));
    const savedOptions = process.env.NODE_OPTIONS;
    try {
      const {program, options} = standInOf(folder);
      if (options !== undefined) {
        process.env.NODE_OPTIONS = options;
      }
      const platform = process.platform === 'win32' ? 'win32' : 'darwin';
      const host = systemRancherHost(platform, {PATH: folder}, '/home/u');
      const exists = await host.exists(program);
      const run = await host.run(program, ['list-settings'], NEVER_ABORTED);
      await host.startDetached(program, ['start']);
      const installed = await rancherPortsOf(
        platform,
        {PATH: folder},
        '/Users/u',
      )?.installed();
      deepStrictEqual([exists, run?.trim(), installed], [true, MOBY, true]);
    } finally {
      if (savedOptions === undefined) {
        delete process.env.NODE_OPTIONS;
      } else {
        process.env.NODE_OPTIONS = savedOptions;
      }
      // The detached start may still be running its copy of node, which Windows will not delete until it ends.
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 250,
      });
    }
  });
});
