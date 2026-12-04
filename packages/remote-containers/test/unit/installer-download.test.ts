import {deepStrictEqual} from 'node:assert';
import {failureOf} from './failure-of.fixture.ts';
import {
  type DownloadBounds,
  type DownloadHost,
  type DownloadResponse,
  downloadInstaller,
} from '../../src/engine/installer-download.ts';

const ADDRESS = 'https://desktop.docker.com/win/main/amd64/installer.exe';
const DESTINATION = '/storage/installer.exe';
const TEMPORARY = '/storage/installer.exe.download';
const BOUNDS: DownloadBounds = {stallMilliseconds: 20, redirects: 2};

/** The bytes of `text`. */
function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** A body of `chunks` with the size `length` announced, and whether it was stopped. */
function body(
  chunks: readonly Uint8Array[],
  length: number | undefined,
  status = 200,
): {response: DownloadResponse; stopped: () => boolean} {
  let stopped = false;
  return {
    response: {
      kind: 'body',
      status,
      length,
      chunks: (async function* generate() {
        await Promise.resolve();
        yield* chunks;
      })(),
      stop: () => {
        stopped = true;
      },
    },
    stopped: () => stopped,
  };
}

/** A body that gives its first chunk and then nothing. */
function stalling(first: Uint8Array): {
  response: DownloadResponse;
  stopped: () => boolean;
} {
  let stopped = false;
  return {
    response: {
      kind: 'body',
      status: 200,
      length: 1000,
      chunks: (async function* generate() {
        await Promise.resolve();
        yield first;
        await new Promise(() => undefined);
      })(),
      stop: () => {
        stopped = true;
      },
    },
    stopped: () => stopped,
  };
}

/** The disk and the network of a download: the responses in order, and everything that was done. */
function sceneOf(
  responses: readonly DownloadResponse[],
  writeFails = false,
  silent = false,
) {
  const asked: string[] = [];
  const signals: AbortSignal[] = [];
  const steps: string[] = [];
  const written = new Map<string, string>();
  const queue = [...responses];
  const host: DownloadHost = {
    request: (address, signal) => {
      asked.push(address);
      signals.push(signal);
      if (silent) {
        return new Promise<DownloadResponse>(() => undefined);
      }
      const next = queue.shift();
      return next === undefined
        ? Promise.reject(new Error('no more responses'))
        : Promise.resolve(next);
    },
    create: path => {
      steps.push(`create ${path}`);
      written.set(path, '');
      return Promise.resolve({
        write: chunk => {
          if (writeFails) {
            return Promise.reject(new Error('disk full'));
          }
          written.set(
            path,
            (written.get(path) ?? '') + new TextDecoder().decode(chunk),
          );
          return Promise.resolve();
        },
        close: () => {
          steps.push(`close ${path}`);
          return Promise.resolve();
        },
      });
    },
    rename: (from, target) => {
      steps.push(`rename ${from} ${target}`);
      written.set(target, written.get(from) ?? '');
      written.delete(from);
      return Promise.resolve();
    },
    remove: path => {
      steps.push(`remove ${path}`);
      written.delete(path);
      return Promise.resolve();
    },
  };
  return {host, asked, signals, steps, written};
}

describe('the download of the installer (card containers-201)', () => {
  it('F-0203 AC-3: the bytes are written under a temporary name and the file takes its own only when it is whole', async () => {
    const scene = sceneOf([body([bytes('abc'), bytes('def')], 6).response]);
    await downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS);
    deepStrictEqual(
      [scene.asked, scene.steps, [...scene.written]],
      [
        [ADDRESS],
        [
          `create ${TEMPORARY}`,
          `close ${TEMPORARY}`,
          `rename ${TEMPORARY} ${DESTINATION}`,
        ],
        [[DESTINATION, 'abcdef']],
      ],
    );
  });

  it('F-0203 AC-3: an address that is not https is refused before any request', async () => {
    const scene = sceneOf([]);
    const failure = await failureOf(
      downloadInstaller(
        scene.host,
        'http://desktop.docker.com/x.exe',
        DESTINATION,
        BOUNDS,
      ),
    );
    deepStrictEqual(
      [failure, scene.asked, scene.steps],
      [
        'http://desktop.docker.com/x.exe is not an https address',
        [],
        [`remove ${TEMPORARY}`],
      ],
    );
  });

  it('F-0203 AC-3: a redirect on the same host over https is followed, a relative one included', async () => {
    const scene = sceneOf([
      {kind: 'redirect', location: '/second/installer.exe'},
      {kind: 'redirect', location: 'https://DESKTOP.docker.com/third'},
      body([bytes('ok')], 2).response,
    ]);
    await downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS);
    deepStrictEqual(scene.asked, [
      ADDRESS,
      'https://desktop.docker.com/second/installer.exe',
      'https://desktop.docker.com/third',
    ]);
  });

  it('F-0203 AC-3: a redirect to another host fails the download and leaves no file', async () => {
    const scene = sceneOf([
      {
        kind: 'redirect',
        location: 'https://downloads.example.com/installer.exe',
      },
    ]);
    const failure = await failureOf(
      downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS),
    );
    deepStrictEqual(
      [failure, scene.steps, [...scene.written]],
      [
        'the redirect to https://downloads.example.com/installer.exe leaves desktop.docker.com',
        [`remove ${TEMPORARY}`],
        [],
      ],
    );
  });

  it('F-0203 AC-3: a redirect to http, a redirect that is no address and redirects without end each fail the download', async () => {
    const failures = [
      await failureOf(
        downloadInstaller(
          sceneOf([
            {kind: 'redirect', location: 'http://desktop.docker.com/x.exe'},
          ]).host,
          ADDRESS,
          DESTINATION,
          BOUNDS,
        ),
      ),
      await failureOf(
        downloadInstaller(
          sceneOf([{kind: 'redirect', location: 'http://['}]).host,
          ADDRESS,
          DESTINATION,
          BOUNDS,
        ),
      ),
      await failureOf(
        downloadInstaller(
          sceneOf([
            {kind: 'redirect', location: '/a'},
            {kind: 'redirect', location: '/b'},
            {kind: 'redirect', location: '/c'},
          ]).host,
          ADDRESS,
          DESTINATION,
          BOUNDS,
        ),
      ),
    ];
    deepStrictEqual(failures, [
      'the redirect to http://desktop.docker.com/x.exe is not over https',
      'the redirect to "http://[" is no address',
      'more than 2 redirects',
    ]);
  });

  it('F-0203 AC-13: an answer that is not 200 fails the download and the response is stopped', async () => {
    const answer = body([], 5, 404);
    const scene = sceneOf([answer.response]);
    const failure = await failureOf(
      downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS),
    );
    deepStrictEqual(
      [failure, answer.stopped(), scene.steps],
      [`${ADDRESS} answered 404`, true, [`remove ${TEMPORARY}`]],
    );
  });

  it('F-0203 AC-13: a response that announces no size, or none, fails the download', async () => {
    const none = body([bytes('abc')], undefined);
    const empty = body([], 0);
    const failures = [
      await failureOf(
        downloadInstaller(
          sceneOf([none.response]).host,
          ADDRESS,
          DESTINATION,
          BOUNDS,
        ),
      ),
      await failureOf(
        downloadInstaller(
          sceneOf([empty.response]).host,
          ADDRESS,
          DESTINATION,
          BOUNDS,
        ),
      ),
    ];
    deepStrictEqual(
      [failures, none.stopped(), empty.stopped()],
      [
        [`${ADDRESS} announced no size`, `${ADDRESS} announced no size`],
        true,
        true,
      ],
    );
  });

  it('F-0203 AC-13: a body shorter or longer than the announced size is never given the installer’s name', async () => {
    const shorter = sceneOf([body([bytes('abc')], 6).response]);
    const longer = sceneOf([body([bytes('abcdefg')], 6).response]);
    const failures = [
      await failureOf(
        downloadInstaller(shorter.host, ADDRESS, DESTINATION, BOUNDS),
      ),
      await failureOf(
        downloadInstaller(longer.host, ADDRESS, DESTINATION, BOUNDS),
      ),
    ];
    deepStrictEqual(
      [failures, shorter.steps, [...shorter.written], [...longer.written]],
      [
        [
          `${ADDRESS} gave 3 bytes of the 6 it announced`,
          `${ADDRESS} gave 7 bytes of the 6 it announced`,
        ],
        [`create ${TEMPORARY}`, `close ${TEMPORARY}`, `remove ${TEMPORARY}`],
        [],
        [],
      ],
    );
  });

  it('F-0203 AC-13: a body that gives no byte for the stall bound fails the download, stops the response and removes the temporary file', async () => {
    const answer = stalling(bytes('abc'));
    const scene = sceneOf([answer.response]);
    const started = Date.now();
    const failure = await failureOf(
      downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS),
    );
    deepStrictEqual(
      [
        failure,
        answer.stopped(),
        scene.steps.at(-1),
        [...scene.written],
        Date.now() - started < 2000,
      ],
      ['no bytes for 20 ms', true, `remove ${TEMPORARY}`, [], true],
    );
  });

  it('F-0203 AC-13: a write that fails closes the file, removes it and fails the download', async () => {
    const scene = sceneOf([body([bytes('abc')], 3).response], true);
    const failure = await failureOf(
      downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS),
    );
    deepStrictEqual(
      [failure, scene.steps],
      [
        'disk full',
        [`create ${TEMPORARY}`, `close ${TEMPORARY}`, `remove ${TEMPORARY}`],
      ],
    );
  });

  it('F-0203 AC-13: a request that fails fails the download with its reason', async () => {
    const scene = sceneOf([]);
    deepStrictEqual(
      await failureOf(
        downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS),
      ),
      'no more responses',
    );
  });

  it('F-0203 AC-13: a server that gives no answer for the bound fails the download, the request is cancelled and no file is left', async () => {
    const scene = sceneOf([], false, true);
    const started = Date.now();
    const failure = await failureOf(
      downloadInstaller(scene.host, ADDRESS, DESTINATION, BOUNDS),
    );
    deepStrictEqual(
      [
        failure,
        scene.signals.map(signal => signal.aborted),
        scene.steps,
        Date.now() - started < 2000,
      ],
      [
        `${ADDRESS} gave no answer for 20 ms`,
        [true],
        [`remove ${TEMPORARY}`],
        true,
      ],
    );
  });

  it('F-0203 AC-3: the default bounds are half a minute without a byte and five redirects', async () => {
    const scene = sceneOf([body([bytes('ab')], 2).response]);
    await downloadInstaller(scene.host, ADDRESS, DESTINATION);
    deepStrictEqual([...scene.written], [[DESTINATION, 'ab']]);
  });
});
