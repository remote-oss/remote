/**
 * @fileoverview The stand-in for GitHub's git hosting that the download host serves under `/git/`: the bare repositories
 * of a folder, `<owner>/<repo>.git`, over git's smart HTTP protocol, answered by `git http-backend`. A clone of
 * `<base>/git/<owner>/<repo>`, with or without `.git`, reads `<folder>/<owner>/<repo>.git`; every other path is 404.
 */

import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import type {IncomingMessage, ServerResponse} from 'node:http';
import path from 'node:path';

/** The path of a request: `/git/<owner>/<repo>/<rest>`, owner and repository one plain name each. */
const GIT_PATH =
  /^\/git\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/([^?]*)(?:\?(.*))?$/;

/** A name made of dots only, which is a folder step and no owner or repository. */
const DOT_NAME = /^\.+$/;

/** The CGI headers `git http-backend` writes before its body: the status line's code, and the rest as headers. */
function cgiHeadOf(head: string): {
  status: number;
  headers: Record<string, string>;
} {
  const headers: Record<string, string> = {};
  let status = 200;
  for (const line of head.split('\r\n')) {
    const separator = line.indexOf(':');
    if (separator === -1) {
      continue;
    }
    const name = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (name.toLowerCase() === 'status') {
      status = Number.parseInt(value, 10);
    } else {
      headers[name] = value;
    }
  }
  return {status, headers};
}

/** Answers `request` from the repositories of `folder`, or with 404 when the path or the repository isn't there. */
export function answerGit(
  request: IncomingMessage,
  response: ServerResponse,
  folder: string,
): void {
  const parsed = GIT_PATH.exec(String(request.url));
  const repository =
    parsed === null ? undefined : `${parsed[1] ?? ''}/${parsed[2] ?? ''}.git`;
  if (
    parsed === null ||
    repository === undefined ||
    DOT_NAME.test(parsed[1] ?? '') ||
    DOT_NAME.test(parsed[2] ?? '') ||
    !existsSync(path.join(folder, repository))
  ) {
    response.writeHead(404, {'Content-Type': 'text/plain'});
    response.end('Not Found');
    return;
  }
  const backend = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env.PATH ?? '',
      GIT_PROJECT_ROOT: folder,
      GIT_HTTP_EXPORT_ALL: '1',
      REQUEST_METHOD: String(request.method),
      PATH_INFO: `/${repository}/${parsed[3] ?? ''}`,
      QUERY_STRING: parsed[4] ?? '',
      CONTENT_TYPE: request.headers['content-type'] ?? '',
      CONTENT_LENGTH: request.headers['content-length'] ?? '',
      HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
      REMOTE_ADDR: request.socket.remoteAddress ?? '',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  request.pipe(backend.stdin);
  let head = Buffer.alloc(0);
  let sent = false;
  backend.stdout.on('data', (chunk: Buffer) => {
    if (sent) {
      response.write(chunk);
      return;
    }
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf('\r\n\r\n');
    if (end === -1) {
      return;
    }
    const answer = cgiHeadOf(head.subarray(0, end).toString('latin1'));
    response.writeHead(answer.status, answer.headers);
    response.write(head.subarray(end + 4));
    sent = true;
  });
  backend.on('close', () => {
    if (!sent) {
      response.writeHead(500, {'Content-Type': 'text/plain'});
    }
    response.end();
  });
}
