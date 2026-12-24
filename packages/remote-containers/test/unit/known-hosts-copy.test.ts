import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  copyKnownHosts,
  readHostKnownHosts,
} from '../../src/personalization/known-hosts-copy.ts';
import {
  addToolTo,
  CONTAINER_VARIABLES,
  restoreVariables,
  setVariable,
} from './container-tools.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const NEVER = new AbortController().signal;

/** What a connection logs when the container's file is there and the host's is not written over it. */
const KEPT_MESSAGE = "the container's known_hosts file was kept";

describe('the known_hosts copy into the container (F-1003 5.0 step 4, BR-11, BR-12)', () => {
  describeHostScriptRuns('run by a real shell', () => {
    let folder = '';
    let remote = '';
    let sink: MemorySink;
    const saved = new Map<string, string | undefined>();

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'known-hosts-'));
      remote = path.join(folder, 'remote');
      mkdirSync(remote);
      const tools = path.join(folder, 'tools');
      mkdirSync(tools);
      for (const name of [
        'sh',
        'id',
        'cut',
        'base64',
        'ln',
        'mkdir',
        'chmod',
        'rm',
      ]) {
        addToolTo(tools, name);
      }
      addToolTo(
        tools,
        'getent',
        `#!/bin/sh\necho "user:x:1000:1000::${remote}:/bin/sh"\n`,
      );
      for (const name of CONTAINER_VARIABLES) {
        saved.set(name, process.env[name]);
      }
      setVariable('PATH', tools);
      setVariable('HOME', remote);
      sink = new MemorySink();
    });

    afterEach(() => {
      restoreVariables(saved);
      rmSync(folder, {recursive: true, force: true});
    });

    /** Copies `bytes`, the host's file, or nothing for a host with none. */
    async function copy(bytes: Buffer | undefined): Promise<void> {
      await copyKnownHosts({
        channel: localChannel({identity: 'here', platform: 'linux'}),
        hostFile: () => Promise.resolve(bytes),
        logger: createLogger(sink, {minimumLevel: () => 'trace'}),
        cancellation: NEVER,
      });
    }

    function target(): string {
      return path.join(remote, '.ssh', 'known_hosts');
    }

    it('F-1003 AC-15: a container with no file gets the host’s bytes as they are, mode 644 in a 700 folder', async () => {
      const bytes = Buffer.from([
        0x68, 0x6f, 0x73, 0x74, 0x0d, 0x0a, 0xff, 0x00,
      ]);
      await copy(bytes);
      deepStrictEqual(
        [
          readFileSync(target()).equals(bytes),
          (statSync(target()).mode & 0o777).toString(8),
          (statSync(path.dirname(target())).mode & 0o777).toString(8),
          sink.lines.map(line => line.message),
        ],
        [
          true,
          '644',
          '700',
          ['the host known_hosts file was copied into the container'],
        ],
      );
    });

    it('F-1003 AC-16: a host with no file creates no folder and no file in the container', async () => {
      await copy(undefined);
      deepStrictEqual(
        [existsSync(path.join(remote, '.ssh')), sink.lines],
        [false, []],
      );
    });

    it('F-1003 AC-17: a file that is there, whatever it holds, is left as it is', async () => {
      mkdirSync(path.join(remote, '.ssh'));
      writeFileSync(target(), 'baked in\n');
      await copy(Buffer.from('host\n'));
      deepStrictEqual(
        [readFileSync(target(), 'utf8'), sink.lines.map(line => line.message)],
        ['baked in\n', [KEPT_MESSAGE]],
      );
    });

    it('F-1003 BR-11: a link that is there is not followed or replaced, even a dangling one', async () => {
      mkdirSync(path.join(remote, '.ssh'));
      symlinkSync(path.join(folder, 'nowhere'), target());
      await copy(Buffer.from('host\n'));
      deepStrictEqual(
        [
          existsSync(path.join(folder, 'nowhere')),
          sink.lines.map(line => line.message),
        ],
        [false, [KEPT_MESSAGE]],
      );
    });

    it('F-1003 BR-11: a home whose .ssh is a file gets nothing, and the connection is not stopped', async () => {
      writeFileSync(path.join(remote, '.ssh'), 'a file\n');
      await copy(Buffer.from('host\n'));
      deepStrictEqual(
        [
          readFileSync(path.join(remote, '.ssh'), 'utf8'),
          sink.lines.map(line => line.message),
        ],
        ['a file\n', [KEPT_MESSAGE]],
      );
    });
  });

  describe('the host’s file', () => {
    it('is read from the .ssh folder of the home, and is none where it is not there', async () => {
      const home = mkdtempSync(path.join(tmpdir(), 'host-home-'));
      try {
        const before = await readHostKnownHosts(home);
        mkdirSync(path.join(home, '.ssh'));
        writeFileSync(path.join(home, '.ssh', 'known_hosts'), 'a b c\n');
        const after = await readHostKnownHosts(home);
        deepStrictEqual([before, after?.toString()], [undefined, 'a b c\n']);
      } finally {
        rmSync(home, {recursive: true, force: true});
      }
    });
  });
});
