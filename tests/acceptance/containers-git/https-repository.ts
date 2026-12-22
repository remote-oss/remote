/**
 * @fileoverview A repository served over HTTPS with basic authentication from a container of the run (card #4663,
 * F-1002 AC-9): `git http-backend` behind a small Node.js server, with a certificate authority the run makes. The
 * authority's certificate is the only thing a client needs to trust it; the server's certificate names the address the
 * clients reach the container at.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {PUBLISHED, serverAddressOf} from '../windows/broken-repository.ts';
import {variable} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** The image of the server: Node.js, Git and OpenSSL, the one the owner repositories' dev containers use. */
const SERVER_IMAGE = 'mcr.microsoft.com/devcontainers/javascript-node:22';

/** The image of the served repository's dev container, which the engine of the run already has. */
const REPOSITORY_IMAGE =
  'mcr.microsoft.com/devcontainers/base@sha256:edfb983aab9c579a385dc23c57d7d3703f5ec920124d99c16204a2cac465aab4';

/** The port the server listens on in its container. */
const PORT = '8443';

/** The account the server asks for. */
export const USER = 'fixture';

/** The password of the account. */
export const PASSWORD = 'fixture-secret-4663';

/** The server: it asks for basic authentication and hands every request that has it to `git http-backend`. */
const SERVER = `
const https = require('https');
const fs = require('fs');
const {spawn} = require('child_process');
const expected = 'Basic ' + Buffer.from(process.env.CREDENTIAL).toString('base64');
function serve() {
  https.createServer({key: fs.readFileSync('/tmp/tls/server.key'), cert: fs.readFileSync('/tmp/tls/server.pem')}, (request, response) => {
    if (request.headers.authorization !== expected) {
      response.writeHead(401, {'WWW-Authenticate': 'Basic realm="fixture"'});
      response.end();
      return;
    }
    const url = new URL(request.url, 'https://fixture.invalid');
    const environment = {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: '/srv',
      GIT_HTTP_EXPORT_ALL: '1',
      REMOTE_USER: 'fixture',
      REQUEST_METHOD: request.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: request.headers['content-type'] || '',
      HTTP_CONTENT_ENCODING: request.headers['content-encoding'] || '',
      HTTP_GIT_PROTOCOL: request.headers['git-protocol'] || '',
    };
    if (request.headers['content-length']) {
      environment.CONTENT_LENGTH = request.headers['content-length'];
    }
    const backend = spawn('git', ['http-backend'], {env: environment});
    request.pipe(backend.stdin);
    let pending = Buffer.alloc(0);
    let sent = false;
    backend.stdout.on('data', chunk => {
      if (sent) {
        response.write(chunk);
        return;
      }
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf('\\r\\n\\r\\n');
      if (end < 0) {
        return;
      }
      let status = 200;
      const headers = {};
      for (const line of pending.subarray(0, end).toString().split('\\r\\n')) {
        const [name, ...value] = line.split(': ');
        if (name.toLowerCase() === 'status') {
          status = parseInt(value.join(': '), 10);
        } else {
          headers[name] = value.join(': ');
        }
      }
      response.writeHead(status, headers);
      response.write(pending.subarray(end + 4));
      sent = true;
    });
    backend.stdout.on('end', () => response.end());
  }).listen(${PORT}, '0.0.0.0');
}
function waitForCertificate() {
  if (fs.existsSync('/tmp/tls/server.pem')) {
    serve();
  } else {
    setTimeout(waitForCertificate, 200);
  }
}
waitForCertificate();
`;

/** What the container runs: the repository, committed and bare under `/srv`, and the server. */
function serveScript(): string {
  return [
    'set -e',
    'mkdir -p /tmp/tls',
    `printf '%s' ${Buffer.from(SERVER).toString('base64')} | base64 -d > /tmp/server.js`,
    'git init -q -b main /tmp/work',
    'cd /tmp/work',
    'mkdir .devcontainer',
    `printf '{"image": "${REPOSITORY_IMAGE}"}\\n' > .devcontainer/devcontainer.json`,
    'git add -A',
    'git commit -q -m private',
    'git clone -q --bare /tmp/work /srv/private.git',
    'exec node /tmp/server.js',
  ].join('; ');
}

/** The commands that make the authority and a server certificate for the IP address `address`, in `/tmp/tls`. */
function certificateScript(address: string): string {
  return [
    'set -e',
    'cd /tmp/tls',
    'openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 2 -subj /CN=acceptance-run-ca -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign',
    'openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj /CN=fixture',
    `printf 'subjectAltName=IP:${address}\\nbasicConstraints=CA:FALSE\\n' > extension`,
    'openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out server.tmp -days 2 -extfile extension',
    'mv server.tmp server.pem',
  ].join('; ');
}

/** A repository served over HTTPS: the address it is cloned from, the certificate to trust, and its removal. */
export interface HttpsRepository {
  /** The address, without the account: the clone is typed with it. */
  url: string;
  /** The host and the port of the address, as a credential names them. */
  hostAndPort: string;
  /** The authority's certificate, in PEM. */
  authority: string;
  /** Removes the serving container. */
  stop(): Promise<void>;
}

/** Waits until a `git ls-remote` of the repository, with the account and the authority, answers from this client. */
async function waitUntilServed(
  url: string,
  authorityFile: string,
): Promise<void> {
  const until = Date.now() + 60_000;
  const withAccount = url.replace('https://', `https://${USER}:${PASSWORD}@`);
  for (;;) {
    try {
      await execFileAsync('git', ['ls-remote', withAccount], {
        env: {...process.env, GIT_SSL_CAINFO: authorityFile},
        timeout: 10_000,
      });
      return;
    } catch (failure) {
      if (Date.now() > until) {
        throw new Error(
          `the repository at ${url} is not served to this client's git: ${String(failure)}`,
          {cause: failure},
        );
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

/**
 * Starts serving `private.git` over HTTPS with basic authentication, and writes the authority's certificate to
 * `authorityFile`.
 */
export async function startHttpsRepository(
  authorityFile: string,
  writeAuthority: (certificate: string) => void,
): Promise<HttpsRepository> {
  const name = `vsc-acceptance-https-repository-${String(process.pid)}`;
  await execFileAsync('docker', ['rm', '-f', name]);
  await execFileAsync('docker', [
    'run',
    '--detach',
    '--name',
    name,
    ...(PUBLISHED ? ['--publish', PORT] : []),
    '--env',
    `CREDENTIAL=${USER}:${PASSWORD}`,
    '--env',
    'GIT_AUTHOR_NAME=fixture',
    '--env',
    'GIT_AUTHOR_EMAIL=fixture@example.invalid',
    '--env',
    'GIT_COMMITTER_NAME=fixture',
    '--env',
    'GIT_COMMITTER_EMAIL=fixture@example.invalid',
    '--env',
    'GIT_CONFIG_GLOBAL=/dev/null',
    '--env',
    'HOME=/tmp',
    '--label',
    `remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    '--entrypoint',
    'sh',
    SERVER_IMAGE,
    '-c',
    serveScript(),
  ]);
  async function stop(): Promise<void> {
    await execFileAsync('docker', ['rm', '-f', name]);
  }
  try {
    const address = await serverAddressOf(name, PORT);
    const hostAndPort = address.includes(':') ? address : `${address}:${PORT}`;
    await execFileAsync('docker', [
      'exec',
      name,
      'sh',
      '-c',
      certificateScript(hostAndPort.split(':')[0] ?? ''),
    ]);
    const {stdout} = await execFileAsync('docker', [
      'exec',
      name,
      'cat',
      '/tmp/tls/ca.pem',
    ]);
    writeAuthority(stdout);
    const url = `https://${hostAndPort}/private.git`;
    await waitUntilServed(url, authorityFile);
    return {url, hostAndPort, authority: stdout, stop};
  } catch (failure) {
    await stop();
    throw failure;
  }
}
