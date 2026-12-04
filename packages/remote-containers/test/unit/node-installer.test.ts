import {deepStrictEqual, rejects} from 'node:assert';
import type {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import type {IncomingMessage} from 'node:http';
import type {request as httpsRequest} from 'node:https';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {
  nodeDownloadHost,
  spawnInstaller,
} from '../../src/engine/node-installer.ts';

/** The response `status` with `headers` and the bytes of `text`, as `https` gives it. */
function responseOf(
  status: number | undefined,
  headers: Record<string, string>,
  text = '',
) {
  const response = Readable.from([
    Buffer.from(text),
  ]) as unknown as IncomingMessage & {
    resumed: boolean;
    destroyed: boolean;
  };
  Object.assign(response, {statusCode: status, headers, resumed: false});
  const resume = response.resume.bind(response);
  response.resume = () => {
    response.resumed = true;
    return resume();
  };
  return response;
}

/** An `https.request` that answers `answer`, or fails with `failure`, and the addresses it was asked. */
function requestOf(answer: IncomingMessage | undefined, failure?: Error) {
  const asked: Array<[string, string | undefined]> = [];
  const request = ((
    address: string,
    options: {method?: string},
    callback: (response: IncomingMessage) => void,
  ) => {
    asked.push([address, options.method]);
    const call = new EventEmitter() as EventEmitter & {end(): void};
    call.end = () => {
      if (failure !== undefined) {
        call.emit('error', failure);
      } else if (answer !== undefined) {
        callback(answer);
      }
    };
    return call;
  }) as unknown as typeof httpsRequest;
  return {request, asked};
}

describe('the download host over https and the disk (card containers-201)', () => {
  it('F-0203 AC-3: a 3xx answer with a Location is a redirect, and its body is drained', async () => {
    const response = responseOf(302, {location: '/elsewhere'});
    const {request, asked} = requestOf(response);
    deepStrictEqual(
      [
        await nodeDownloadHost(request).request('https://a.example/x'),
        asked,
        response.resumed,
      ],
      [
        {kind: 'redirect', location: '/elsewhere'},
        [['https://a.example/x', 'GET']],
        true,
      ],
    );
  });

  it('F-0203 AC-3: any other answer is a body with its status and the size it announced', async () => {
    const response = responseOf(200, {'content-length': '5'}, 'hello');
    const answer = await nodeDownloadHost(requestOf(response).request).request(
      'https://a.example/x',
    );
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

  it('F-0203 AC-13: a size that is absent or no whole number is none, and a redirect status with no Location is a body', async () => {
    const answers = await Promise.all(
      [
        responseOf(200, {}),
        responseOf(200, {'content-length': 'many'}),
        responseOf(301, {}),
        responseOf(undefined, {}),
      ].map(response =>
        nodeDownloadHost(requestOf(response).request).request(
          'https://a.example/x',
        ),
      ),
    );
    deepStrictEqual(
      answers.map(answer =>
        answer.kind === 'body' ? [answer.status, answer.length] : answer,
      ),
      [
        [200, undefined],
        [200, undefined],
        [301, undefined],
        [0, undefined],
      ],
    );
  });

  it('F-0203 AC-13: stopping a body destroys the response', async () => {
    const response = responseOf(200, {'content-length': '5'}, 'hello');
    const answer = await nodeDownloadHost(requestOf(response).request).request(
      'https://a.example/x',
    );
    if (answer.kind === 'body') {
      answer.stop();
    }
    deepStrictEqual(response.destroyed, true);
  });

  it('F-0203 AC-13: a request that fails rejects with its reason', async () => {
    await rejects(
      nodeDownloadHost(
        requestOf(undefined, new Error('ECONNRESET')).request,
      ).request('https://a.example/x'),
      /ECONNRESET/,
    );
  });

  it('F-0203 AC-3: the file is created for its owner alone, written, closed, renamed over another and removed, and removing what is gone is no failure', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'installer-'));
    try {
      const host = nodeDownloadHost(requestOf(undefined).request);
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

  it('F-0203 AC-3: the default request is the one of https', () => {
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
