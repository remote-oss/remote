import {deepStrictEqual, rejects} from 'node:assert';
import type {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  nodeDownloadHost,
  spawnInstaller,
} from '../../src/engine/node-installer.ts';

/** A body of the chunks `texts` whose cancelling is recorded in `state`. */
function bodyOf(texts: readonly string[], state: {cancelled: boolean}) {
  const queue = [...texts];
  return new ReadableStream<Uint8Array>({
    pull: controller => {
      const next = queue.shift();
      if (next === undefined) {
        controller.close();
      } else {
        controller.enqueue(new TextEncoder().encode(next));
      }
    },
    cancel: () => {
      state.cancelled = true;
    },
  });
}

/** A `fetch` that answers `answer`, or fails with `failure`, and what it was asked. */
function fetchOf(answer: Response | undefined, failure?: Error) {
  const asked: Array<[string, RequestInit | undefined]> = [];
  const fetchResource = ((address: string, init?: RequestInit) => {
    asked.push([address, init]);
    return failure === undefined
      ? Promise.resolve(answer)
      : Promise.reject(failure);
  }) as unknown as typeof fetch;
  return {fetchResource, asked};
}

describe('the download host over fetch and the disk (card containers-201)', () => {
  it('F-0203 AC-3, AC-13: a request is a GET that follows no redirect itself, asks for the unencoded body and carries the cancellation, so that the editor’s proxy settings apply to it', async () => {
    const cancellation = new AbortController();
    const {fetchResource, asked} = fetchOf(
      new Response('hello', {status: 200, headers: {'content-length': '5'}}),
    );
    await nodeDownloadHost(fetchResource).request(
      'https://a.example/x',
      cancellation.signal,
    );
    deepStrictEqual(asked, [
      [
        'https://a.example/x',
        {
          method: 'GET',
          redirect: 'manual',
          headers: {'accept-encoding': 'identity'},
          signal: cancellation.signal,
        },
      ],
    ]);
  });

  it('F-0203 AC-3: a 3xx answer with a Location is a redirect, and its body is cancelled', async () => {
    const state = {cancelled: false};
    const {fetchResource} = fetchOf(
      new Response(bodyOf(['x'], state), {
        status: 302,
        headers: {location: '/elsewhere'},
      }),
    );
    deepStrictEqual(
      [
        await nodeDownloadHost(fetchResource).request(
          'https://a.example/x',
          new AbortController().signal,
        ),
        state.cancelled,
      ],
      [{kind: 'redirect', location: '/elsewhere'}, true],
    );
  });

  it('F-0203 AC-3: any other answer is a body with its status and the size it announced', async () => {
    const answer = await nodeDownloadHost(
      fetchOf(
        new Response('hello', {status: 200, headers: {'content-length': '5'}}),
      ).fetchResource,
    ).request('https://a.example/x', new AbortController().signal);
    if (answer.kind !== 'body') {
      throw new Error('expected a body');
    }
    const received: string[] = [];
    for await (const chunk of answer.chunks) {
      received.push(Buffer.from(chunk).toString());
    }
    deepStrictEqual(
      [answer.status, answer.length, received],
      [200, 5, ['hello']],
    );
  });

  it('F-0203 AC-13: a size that is absent or no whole number is none, a redirect status with no Location is a body, and a body that is none is empty', async () => {
    const answers = await Promise.all(
      [
        new Response('a', {status: 200}),
        new Response('a', {status: 200, headers: {'content-length': 'many'}}),
        new Response('a', {status: 301}),
        new Response(null, {status: 204}),
      ].map(response =>
        nodeDownloadHost(fetchOf(response).fetchResource).request(
          'https://a.example/x',
          new AbortController().signal,
        ),
      ),
    );
    const chunks: number[] = [];
    for (const answer of answers) {
      let count = 0;
      if (answer.kind === 'body') {
        for await (const chunk of answer.chunks) {
          count += chunk.byteLength;
        }
      }
      chunks.push(count);
    }
    deepStrictEqual(
      [
        answers.map(answer =>
          answer.kind === 'body' ? [answer.status, answer.length] : answer,
        ),
        chunks,
      ],
      [
        [
          [200, undefined],
          [200, undefined],
          [301, undefined],
          [204, undefined],
        ],
        [1, 1, 1, 0],
      ],
    );
  });

  it('F-0203 AC-13: stopping a body cancels the response', async () => {
    const state = {cancelled: false};
    const answer = await nodeDownloadHost(
      fetchOf(
        new Response(bodyOf(['hello'], state), {
          status: 200,
          headers: {'content-length': '5'},
        }),
      ).fetchResource,
    ).request('https://a.example/x', new AbortController().signal);
    if (answer.kind === 'body') {
      answer.stop();
    }
    await new Promise(resolve => setImmediate(resolve));
    deepStrictEqual(state.cancelled, true);
  });

  it('F-0203 AC-13: a request that fails rejects with its reason', async () => {
    await rejects(
      nodeDownloadHost(
        fetchOf(undefined, new Error('ECONNRESET')).fetchResource,
      ).request('https://a.example/x', new AbortController().signal),
      /ECONNRESET/,
    );
  });

  it('F-0203 AC-3: the file is created for its owner alone, written, closed, renamed over another and removed, and removing what is gone is no failure', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'installer-'));
    try {
      const host = nodeDownloadHost(fetchOf(undefined).fetchResource);
      const temporary = path.join(folder, 'installer.exe.download');
      const destination = path.join(folder, 'installer.exe');
      const file = await host.create(temporary);
      await file.write(new TextEncoder().encode('abc'));
      await file.write(new TextEncoder().encode('def'));
      await file.close();
      await host.rename(temporary, destination);
      const text = readFileSync(destination, 'utf8');
      await host.remove(destination);
      await host.remove(destination);
      deepStrictEqual(
        [text, existsSync(temporary), existsSync(destination)],
        ['abcdef', false, false],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('F-0203 AC-3: the default request is the one of fetch', () => {
    deepStrictEqual(typeof nodeDownloadHost().request, 'function');
  });
});

/** A child process the row drives by its events. */
function childOf(): EventEmitter {
  return new EventEmitter();
}

describe('the start of the installer (card containers-201)', () => {
  it('F-0203 AC-29: the program is started with no arguments and no shell, and its exit code ends its run', async () => {
    const child = childOf();
    const started: Array<[string, readonly string[], unknown]> = [];
    const pending = spawnInstaller('C:\\storage\\installer.exe', ((
      file: string,
      argv: readonly string[],
      options: unknown,
    ) => {
      started.push([file, argv, options]);
      return child;
    }) as unknown as typeof spawn);
    child.emit('spawn');
    const running = await pending;
    child.emit('close', 0);
    deepStrictEqual(
      [started, await running.exited],
      [
        [['C:\\storage\\installer.exe', [], {shell: false, stdio: 'ignore'}]],
        0,
      ],
    );
  });

  it('F-0203 AC-4: a process ended by a signal has the exit code 1', async () => {
    const child = childOf();
    const pending = spawnInstaller(
      'x',
      (() => child) as unknown as typeof spawn,
    );
    child.emit('spawn');
    const running = await pending;
    child.emit('close', null);
    deepStrictEqual(await running.exited, 1);
  });

  it('F-0203 AC-4: a program that cannot start gives a run whose exit rejects with the reason', async () => {
    const child = childOf();
    const pending = spawnInstaller(
      'x',
      (() => child) as unknown as typeof spawn,
    );
    child.emit('error', new Error('spawn EACCES'));
    const running = await pending;
    await rejects(running.exited, /spawn EACCES/);
  });

  it('F-0203 AC-29: the default start is the one of child_process, which runs a real program', async () => {
    // Node with no argument and no input reads nothing and ends with 0.
    const running = await spawnInstaller(process.execPath);
    deepStrictEqual(await running.exited, 0);
  });
});
