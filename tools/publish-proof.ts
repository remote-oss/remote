/**
 * @fileoverview publish-proof: the interim publisher (`tools/publish/`: ovsx 1.4.0, with `@vscode/vsce` forced to
 * 2.26.0, ADR-0002 decision 8 as amended for #3385) uploads a prebuilt VSIX as it is. Run against a stand-in registry on
 * this machine, with a stand-in token, the publisher must send one `POST /api/-/publish` whose body is the VSIX's
 * bytes, as `application/octet-stream`, with the token in the `Authorization` header and not in the deprecated
 * `token` query parameter (Open VSX's API description, https://open-vsx.org/v3/api-docs).
 *
 *   node tools/publish-proof.ts <vsix>   after `npm ci --ignore-scripts` in tools/publish
 */

import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** The token the stand-in registry expects: not a credential of any real registry. */
const STAND_IN_TOKEN = 'stand-in-token';

/** The publisher that publish.yml runs, relative to the repository, once `npm ci` has installed it. */
export const PUBLISHER = 'tools/publish/node_modules/.bin/ovsx';

/** A request the stand-in registry received. */
interface Received {
  method: string;
  pathname: string;
  query: string[];
  authorization: string | undefined;
  contentType: string | undefined;
  body: Buffer;
}

/**
 * The version the stand-in registry reports: open-vsx.org's own (`GET /api/version`, 2026-11-28). ovsx sends the token
 * in the query as well to a registry it reads as older than 1.3.0, so the proof is made against the current one.
 */
const REGISTRY_VERSION = 'v1.4.0-ef.1';

/** The answer of the stand-in registry to `request`: its version, a publish, or no such call. */
function answerOf(request: Received): [number, object] {
  if (request.pathname === '/api/version') {
    return [200, {version: REGISTRY_VERSION}];
  }
  if (request.method === 'POST' && request.pathname === '/api/-/publish') {
    return [201, {namespace: 'stand-in', name: 'stand-in', version: '0.0.0'}];
  }
  return [404, {error: 'the stand-in registry has no such call'}];
}

/** Runs `command` with `commandArguments` and the stand-in token, and gives its exit status and standard error. */
function runPublisher(
  command: readonly string[],
  commandArguments: readonly string[],
): Promise<{status: number | null; stderr: string}> {
  return new Promise(resolve => {
    const child = spawn(
      String(command[0]),
      [...command.slice(1), ...commandArguments],
      {
        env: {...process.env, OVSX_PAT: STAND_IN_TOKEN},
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', status => {
      resolve({status, stderr});
    });
  });
}

/**
 * What is wrong with the upload of `vsix` by the publisher `command` (its program and its first arguments; the proof
 * adds `publish <vsix> -r <registry>`), against a stand-in registry; none when it uploads the VSIX as it is.
 */
export async function uploadProblems(
  command: readonly string[],
  vsix: string,
): Promise<string[]> {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(String(request.url), 'http://stand-in');
      const entry: Received = {
        method: String(request.method),
        pathname: url.pathname,
        query: [...url.searchParams.keys()],
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'],
        body: Buffer.concat(chunks),
      };
      received.push(entry);
      const [status, answer] = answerOf(entry);
      response.writeHead(status, {'content-type': 'application/json'});
      response.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address() as AddressInfo;
  const outcome = await runPublisher(command, [
    'publish',
    vsix,
    '-r',
    `http://127.0.0.1:${String(port)}`,
  ]);
  await new Promise(resolve => server.close(resolve));
  if (outcome.status !== 0) {
    return [
      `the publisher exited with ${String(outcome.status)}: ${outcome.stderr.trim().split('\n').at(-1) ?? ''}`,
    ];
  }
  const uploads = received.filter(
    entry => entry.method === 'POST' && entry.pathname === '/api/-/publish',
  );
  if (uploads.length !== 1) {
    return [`the publisher sent ${String(uploads.length)} uploads, not one`];
  }
  const [upload] = uploads as [Received];
  return [
    ...(upload.body.equals(readFileSync(vsix))
      ? []
      : ["the upload's body is not the VSIX's bytes"]),
    ...(upload.contentType === 'application/octet-stream'
      ? []
      : [
          `the upload's content type is ${String(upload.contentType)}, not application/octet-stream`,
        ]),
    ...(upload.authorization === `Bearer ${STAND_IN_TOKEN}`
      ? []
      : ['the upload does not carry the token in its Authorization header']),
    ...received
      .filter(entry => entry.query.includes('token'))
      .map(entry => `${entry.pathname} carries the token in its query`),
  ];
}

if (isMainModule(import.meta.url)) {
  const vsix = process.argv[2] ?? '';
  const problems = await uploadProblems(
    [path.join(REPOSITORY_ROOT, PUBLISHER)],
    vsix,
  );
  for (const problem of problems) {
    console.error(`publish-proof: ${problem}`);
  }
  if (problems.length === 0) {
    console.log(
      `publish-proof: ${PUBLISHER} uploads ${vsix} as it is, with the token in its Authorization header`,
    );
  }
  process.exitCode = problems.length === 0 ? 0 : 1;
}
