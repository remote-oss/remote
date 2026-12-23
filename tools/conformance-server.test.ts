import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startPinnedHost} from './acceptance-downloads.ts';
import {packageIdentity, replayWorkflow} from './conformance-files.ts';
import {
  archiveFile,
  BASE_PATH,
  cacheKeyOf,
  FETCH_TRIES,
  fetchArchives,
  fetchBytes,
  HOST_ADDRESS,
  main,
  PINNED_SERVER,
  retriedDownload,
  serveArchives,
  TARGETS_ADDRESS,
} from './conformance-server.ts';
import {messageOf, REPOSITORY_ROOT} from './repository.ts';

/** The bytes the rows serve, by platform, and the pins they match. */
const BYTES: Readonly<Record<string, string>> = {
  'linux-x64': 'the x64 server',
  'linux-alpine': 'the alpine server',
};
const PINS = Object.fromEntries(
  Object.entries(BYTES).map(([platform, text]) => [
    platform,
    createHash('sha256').update(text).digest('hex'),
  ]),
);

/** The update service's address of a platform's archive of the pinned commit. */
function updateAddress(platform: string): string {
  return `https://update.code.visualstudio.com/commit:${PINNED_SERVER.commit}/server-${platform}/stable`;
}

/** A download from the rows' update service, recording each address asked: an archive's bytes, or `served` for all. */
function recording(
  asked: string[],
  served?: string,
): (address: string) => Promise<Uint8Array> {
  return address => {
    asked.push(address);
    const platform = /server-(?<platform>[a-z0-9-]+)\/stable$/u.exec(address)
      ?.groups?.platform;
    return Promise.resolve(
      new TextEncoder().encode(served ?? BYTES[platform ?? ''] ?? ''),
    );
  };
}

/**
 * A download that fails its first `drops` calls as the update service's dropped connection does, and then gives the
 * archive `recording` gives, recording each address asked.
 */
function dropping(
  asked: string[],
  drops: number,
): (address: string) => Promise<Uint8Array> {
  const archive = recording([]);
  return address => {
    asked.push(address);
    return asked.length <= drops
      ? Promise.reject(new TypeError(`terminated ${String(asked.length)}`))
      : archive(address);
  };
}

/** What `pending` rejects with, as its message; empty when it resolves. */
async function failure(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
    return '';
  } catch (caught) {
    return messageOf(caught);
  }
}

/** Ignores a command line's output. */
function discard(): void {
  // the output is not checked
}

describe("the conformance replay's server source", function () {
  this.timeout(30000);
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'conformance-server-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it("#3767: fetch takes each pinned archive from the update service's address of the pinned commit, and keeps a matching file", async () => {
    const asked: string[] = [];
    const files = await fetchArchives(folder, recording(asked), PINS);
    const again = await fetchArchives(folder, recording(asked), PINS);
    deepStrictEqual(
      [files, again, asked, files.map(file => readFileSync(file, 'utf8'))],
      [
        [archiveFile(folder, 'linux-x64'), archiveFile(folder, 'linux-alpine')],
        files,
        [updateAddress('linux-x64'), updateAddress('linux-alpine')],
        ['the x64 server', 'the alpine server'],
      ],
    );
  });

  it('#3767: a download that does not match its pin fails the fetch and writes nothing', async () => {
    const failed = await failure(
      fetchArchives(folder, recording([], 'not the server'), PINS),
    );
    deepStrictEqual(
      [failed, readdirSync(folder)],
      ['the server archive for linux-x64 does not match its pinned sha256', []],
    );
  });

  it('#3767, #5707: the editor commit pins the recorded editor, and each served archive is pinned, the arm64 one for SSH targets on an arm64 runner', () => {
    deepStrictEqual(
      [PINNED_SERVER.commit, Object.keys(PINNED_SERVER.sha256)],
      [
        '04c0d99f4fb0d8afe6ce4f0c58e31e183ac3e4b1',
        ['linux-x64', 'linux-alpine', 'linux-arm64'],
      ],
    );
  });

  it('#3767: serve answers each archive whole at its path below the base path, and 404 for another commit, platform, quality or path', async () => {
    await fetchArchives(folder, recording([]), PINS);
    const logFile = path.join(folder, 'requests.log');
    const host = await serveArchives(folder, 0, logFile, PINS);
    const base = `http://${HOST_ADDRESS}:${String(host.port)}${BASE_PATH}`;
    const commit = `commit:${PINNED_SERVER.commit}`;
    try {
      const answers: Array<[number, string]> = [];
      for (const below of [
        `/${commit}/server-linux-x64/stable`,
        `/${commit}/server-linux-alpine/stable`,
        '/commit:0000000000000000000000000000000000000000/server-linux-x64/stable',
        `/${commit}/server-linux-arm64/stable`,
        `/${commit}/server-darwin/stable`,
        `/${commit}/server-linux-x64/insider`,
        `/${commit}/cli-alpine-x64/stable`,
        '',
      ]) {
        const response = await fetch(`${base}${below}`);
        answers.push([response.status, await response.text()]);
      }
      deepStrictEqual(
        [answers, readFileSync(logFile, 'utf8').trimEnd().split('\n').length],
        [
          [
            [200, 'the x64 server'],
            [200, 'the alpine server'],
            [404, ''],
            [404, ''],
            [404, ''],
            [404, ''],
            [404, ''],
            [404, ''],
          ],
          8,
        ],
      );
    } finally {
      await host.stop();
    }
  });

  it("#4502: serve answers our build's Alpine x64 path with the pinned linux-alpine archive, and no other Alpine path, nor that one without its pin", async () => {
    await fetchArchives(folder, recording([]), PINS);
    const commit = `commit:${PINNED_SERVER.commit}`;
    const answers: Array<Array<[number, string]>> = [];
    for (const pins of [PINS, {'linux-x64': PINS['linux-x64'] ?? ''}]) {
      const host = await serveArchives(
        folder,
        0,
        path.join(folder, 'requests.log'),
        pins,
      );
      const base = `http://${HOST_ADDRESS}:${String(host.port)}${BASE_PATH}`;
      try {
        const served: Array<[number, string]> = [];
        for (const below of [
          `/${commit}/server-alpine-x64/stable`,
          `/${commit}/server-alpine-arm64/stable`,
          `/${commit}/server-alpine-x64/insider`,
        ]) {
          const response = await fetch(`${base}${below}`);
          served.push([response.status, await response.text()]);
        }
        answers.push(served);
      } finally {
        await host.stop();
      }
    }
    deepStrictEqual(answers, [
      [
        [200, 'the alpine server'],
        [404, ''],
        [404, ''],
      ],
      [
        [404, ''],
        [404, ''],
        [404, ''],
      ],
    ]);
  });

  it('#3767: serve refuses a missing archive or one that does not match its pin, and fetches nothing', async () => {
    const missing = await failure(
      serveArchives(folder, 0, path.join(folder, 'log'), PINS),
    );
    writeFileSync(archiveFile(folder, 'linux-x64'), 'changed');
    writeFileSync(
      archiveFile(folder, 'linux-alpine'),
      BYTES['linux-alpine'] ?? '',
    );
    const changed = await failure(
      serveArchives(folder, 0, path.join(folder, 'log'), PINS),
    );
    deepStrictEqual(
      [
        missing,
        changed,
        readFileSync(archiveFile(folder, 'linux-x64'), 'utf8'),
      ],
      [
        `${updateAddress('linux-x64')} was not fetched: run fetch before serve`,
        `${updateAddress('linux-x64')} was not fetched: run fetch before serve`,
        'changed',
      ],
    );
  });

  it('#3767: the command line fetches, then serves and prints the base URL', async () => {
    const written: string[] = [];
    function write(text: string): void {
      written.push(text);
    }
    await main(['fetch', folder], write, recording([]), PINS);
    const host = await main(
      ['serve', folder, '0', path.join(folder, 'log')],
      write,
      recording([]),
      PINS,
    );
    try {
      deepStrictEqual(written, [
        `fetched ${archiveFile(folder, 'linux-x64')}\n`,
        `fetched ${archiveFile(folder, 'linux-alpine')}\n`,
        `serving http://127.0.0.1:${String(host?.port)}/server\n`,
      ]);
    } finally {
      await host?.stop();
    }
  });

  it("#3785: with --targets the command line serves on the targets' address too, on the same port, and prints both", async () => {
    const written: string[] = [];
    function write(text: string): void {
      written.push(text);
    }
    await main(['fetch', folder], discard, recording([]), PINS);
    const host = await main(
      ['serve', folder, '0', path.join(folder, 'log'), '--targets'],
      write,
      recording([]),
      PINS,
      '127.0.0.2',
    );
    try {
      const answers: number[] = [];
      for (const address of [HOST_ADDRESS, '127.0.0.2']) {
        const response = await fetch(
          `http://${address}:${String(host?.port)}${BASE_PATH}/none`,
        );
        answers.push(response.status);
      }
      deepStrictEqual(
        [written, answers],
        [
          [
            `serving http://127.0.0.1:${String(host?.port)}/server\n`,
            `serving http://127.0.0.2:${String(host?.port)}/server\n`,
          ],
          [404, 404],
        ],
      );
    } finally {
      await host?.stop();
    }
  });

  it('#4641: a failed download is tried again after a pause that grows with each try, and each failure but the last is written', async () => {
    const asked: string[] = [];
    const written: string[] = [];
    const paused: number[] = [];
    const bytes = await retriedDownload(
      dropping(asked, 2),
      {tries: 3, pauseMilliseconds: 100},
      text => written.push(text),
      milliseconds => {
        paused.push(milliseconds);
        return Promise.resolve();
      },
    )(updateAddress('linux-x64'));
    deepStrictEqual(
      [new TextDecoder().decode(bytes), asked.length, written, paused],
      [
        'the x64 server',
        3,
        [
          `try 1 of 3 failed for ${updateAddress('linux-x64')}: terminated 1\n`,
          `try 2 of 3 failed for ${updateAddress('linux-x64')}: terminated 2\n`,
        ],
        [100, 200],
      ],
    );
  });

  it('#4641: when every try fails, the last failure is thrown after the last try', async () => {
    const asked: string[] = [];
    const written: string[] = [];
    const failed = await failure(
      retriedDownload(
        dropping(asked, 3),
        {tries: 3, pauseMilliseconds: 0},
        text => written.push(text),
      )(updateAddress('linux-alpine')),
    );
    deepStrictEqual(
      [failed, asked.length, written.length],
      ['terminated 3', 3, 2],
    );
  });

  it('#4641: the command line tries a dropped download again, prints the failed try, and the fetch gets three tries', async () => {
    const asked: string[] = [];
    const written: string[] = [];
    await main(
      ['fetch', folder],
      text => written.push(text),
      dropping(asked, 1),
      PINS,
      TARGETS_ADDRESS,
      {tries: 2, pauseMilliseconds: 0},
    );
    deepStrictEqual(
      [written, asked, FETCH_TRIES.tries],
      [
        [
          `try 1 of 2 failed for ${updateAddress('linux-x64')}: terminated 1\n`,
          `fetched ${archiveFile(folder, 'linux-x64')}\n`,
          `fetched ${archiveFile(folder, 'linux-alpine')}\n`,
        ],
        [
          updateAddress('linux-x64'),
          updateAddress('linux-x64'),
          updateAddress('linux-alpine'),
        ],
        3,
      ],
    );
  });

  it('#4641: the cache key is the pinned commit and each platform with its sha256, and the command line prints it', async () => {
    const written: string[] = [];
    await main(['cache-key'], text => written.push(text), recording([]), PINS);
    const key = `conformance-server-${PINNED_SERVER.commit}-linux-x64-${String(PINS['linux-x64'])}-linux-alpine-${String(PINS['linux-alpine'])}`;
    deepStrictEqual([cacheKeyOf(PINS), written], [key, [`${key}\n`]]);
  });

  it('#4641: the replay job restores the server folder under the cache key before the fetch, the fetch and serve use that folder, and a fetched folder is saved once its host serves', () => {
    const workflow = replayWorkflow();
    const keyStep = workflow.indexOf(
      'run: echo "key=$(node tools/conformance-server.ts cache-key)" >> "$GITHUB_OUTPUT"',
    );
    const restore =
      /- id: server-cache\n\s+uses: actions\/cache\/restore@[0-9a-f]{40} # v[\d.]+\n\s+with:\n\s+path: (?<path>\S+)\n\s+key: \$\{\{ steps\.server-key\.outputs\.key \}\}\n/u.exec(
        workflow,
      );
    const fetchStep = workflow.indexOf('tools/conformance-server.ts fetch');
    const serving = workflow.indexOf(
      `grep -q '^serving ' "$RUNNER_TEMP/server-host.out"\n`,
    );
    const save =
      /- if: steps\.server-cache\.outputs\.cache-hit != 'true'\n\s+uses: actions\/cache\/save@[0-9a-f]{40} # v[\d.]+\n\s+with:\n\s+path: (?<path>\S+)\n\s+key: \$\{\{ steps\.server-key\.outputs\.key \}\}\n/u.exec(
        workflow,
      );
    const folder =
      /folder="\$GITHUB_WORKSPACE\/(?<path>[^"]+)"\n[^]*?tools\/conformance-server\.ts fetch "\$folder"\n\s+nohup node tools\/conformance-server\.ts serve "\$folder"/u.exec(
        workflow,
      );
    const nextStep = workflow.indexOf('\n      - ', serving);
    deepStrictEqual(
      [
        keyStep > 0 && keyStep < (restore?.index ?? -1),
        (restore?.index ?? Infinity) < fetchStep,
        restore?.groups?.path,
        fetchStep < serving && workflow.indexOf('- ', nextStep) === save?.index,
        save?.groups?.path,
      ],
      [true, true, folder?.groups?.path, true, folder?.groups?.path],
    );
  });

  it('#3767: by default, the command line serves only the real pins, and an incomplete command line throws its usage', async () => {
    const failures = [
      await failure(
        main(['serve', folder, '0', path.join(folder, 'log')], discard),
      ),
    ];
    for (const argv of [
      [],
      ['fetch'],
      ['serve', folder, '0'],
      ['serve', folder, '0', path.join(folder, 'log'), '--all'],
      [
        'serve',
        folder,
        '0',
        path.join(folder, 'log'),
        '--targets',
        '--targets',
      ],
      ['list', folder],
      ['cache-key', folder],
    ]) {
      failures.push(await failure(main(argv, discard)));
    }
    const usage =
      'usage: conformance-server.ts fetch <folder> | serve <folder> <port> <log file> [--targets] | cache-key';
    deepStrictEqual(
      [failures, existsSync(path.join(folder, 'log'))],
      [
        [
          `${updateAddress('linux-x64')} was not fetched: run fetch before serve`,
          usage,
          usage,
          usage,
          usage,
          usage,
          usage,
          usage,
        ],
        false,
      ],
    );
  });

  it('#3767: a download reads a 200 whole and fails on any other status', async () => {
    writeFileSync(path.join(folder, 'archive'), 'the bytes');
    const host = await startPinnedHost({
      addresses: [HOST_ADDRESS],
      port: 0,
      archives: {'/a': path.join(folder, 'archive')},
      logFile: path.join(folder, 'log'),
    });
    const base = `http://${HOST_ADDRESS}:${String(host.port)}`;
    try {
      deepStrictEqual(
        [
          new TextDecoder().decode(await fetchBytes(`${base}/a`)),
          await failure(fetchBytes(`${base}/b`)),
        ],
        ['the bytes', `${base}/b: 404`],
      );
    } finally {
      await host.stop();
    }
  });

  it("#3767: the identity file's server URL is the stand-in host's base URL at the workflow's port, and the workflow's editor commit is the pinned one", () => {
    const workflow = replayWorkflow();
    const identity = packageIdentity('remote-containers') as {
      reimplementation: {settings: Record<string, unknown>};
    };
    const port = /CONFORMANCE_SERVER_PORT: '(?<port>\d+)'/u.exec(workflow)
      ?.groups?.port;
    const commit = /VSCODE_COMMIT: '(?<commit>[0-9a-f]{40})'/u.exec(workflow)
      ?.groups?.commit;
    deepStrictEqual(
      [
        identity.reimplementation.settings['remote.serverDownloadBaseUrl'],
        commit,
      ],
      [
        `http://${HOST_ADDRESS}:${String(port)}${BASE_PATH}`,
        PINNED_SERVER.commit,
      ],
    );
  });

  it("#3785: the targets' address is the first of the runner's targets block, and the SSH package's template names it at the workflow's port", () => {
    const sshtarget = readFileSync(
      path.join(
        REPOSITORY_ROOT,
        'tests',
        'conformance',
        'runner',
        'encode',
        'sshtarget.py',
      ),
      'utf8',
    );
    const network = /^TARGETS_BLOCK = "(?<network>[\d.]+)\/\d+"$/mu.exec(
      sshtarget,
    )?.groups?.network;
    const octets = String(network).split('.').map(Number);
    const port = /CONFORMANCE_SERVER_PORT: '(?<port>\d+)'/u.exec(
      replayWorkflow(),
    )?.groups?.port;
    const identity = packageIdentity('remote-ssh') as {
      reimplementation: {settings: Record<string, unknown>};
    };
    deepStrictEqual(
      [
        [...octets.slice(0, 3), Number(octets[3]) + 1].join('.'),
        identity.reimplementation.settings[
          'remote.SSH.serverDownloadUrlTemplate'
        ],
      ],
      [
        TARGETS_ADDRESS,
        `http://${TARGETS_ADDRESS}:${String(port)}${BASE_PATH}/commit:\${commit}/server-\${os}-\${arch}/\${quality}`,
      ],
    );
  });
});
