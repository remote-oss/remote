/**
 * @fileoverview The askpass measurement of a Windows client, kept on its proof branch: whether git, ssh and docker run
 * lib-helper's askpass launcher, and the launcher folder's ACL. It changes nothing; each step prints its facts.
 */

import {spawn, spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {homedir, tmpdir, userInfo} from 'node:os';
import path from 'node:path';
import {
  installLauncher,
  nodeLauncherFiles,
} from '../packages/lib-helper/src/askpass/launcher.ts';
import {runtimeFolder} from '../packages/lib-helper/src/endpoint/path.ts';

/** What one program run gave: its exit, the end of its standard error and the stub's lines it caused. */
interface RunFacts {
  status: number | null;
  timedOut: boolean;
  stderrTail: string[];
  stubLines: string[];
}

const WORK = mkdtempSync(path.join(tmpdir(), 'askpass-5989-'));
const STUB_LOG = path.join(WORK, 'stub', 'stub.log');
const SSH_PORT = 2222;
const USER = userInfo().username;
const OPENSSH = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'OpenSSH',
);
const SSH_CLIENT = path.join(OPENSSH, 'ssh.exe');

/** A path as OpenSSH's configuration reads it: forward slashes, which its parser takes as they are. */
function configPath(file: string): string {
  return file.replaceAll('\\', '/');
}

/** The stub the launcher starts: it records its question and answers it with fixed words. */
const STUB_TEXT = [
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'const argv = process.argv.slice(2);',
  "const question = argv.join(' ');",
  'fs.appendFileSync(',
  "  path.join(__dirname, 'stub.log'),",
  '  JSON.stringify({argv, electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null}) + "\\n",',
  ');',
  'const answer = /username/i.test(question)',
  "  ? 'user'",
  '  : /password|passphrase/i.test(question)',
  "    ? 'secret'",
  '    : /yes\\/no|continue connecting|fingerprint/i.test(question)',
  "      ? 'yes'",
  "      : '';",
  'process.stdout.write(answer + "\\n");',
  '',
].join('\n');

/** Prints one line of the result, under its step. */
function record(step: string, text: string): void {
  process.stdout.write(`measure ${step}: ${text}\n`);
}

/** The stub's lines so far. */
function stubLines(): string[] {
  return existsSync(STUB_LOG)
    ? readFileSync(STUB_LOG, 'utf8').split('\n').filter(Boolean)
    : [];
}

/** Runs `program` with `argumentList` and `environment` added, its input closed, for at most `limit` ms. */
function run(
  program: string,
  argumentList: readonly string[],
  environment: Record<string, string | undefined>,
  limit = 90_000,
): Promise<RunFacts> {
  const before = stubLines().length;
  return new Promise(resolve => {
    const env = Object.fromEntries(
      Object.entries({...process.env, ...environment}).filter(
        ([, value]) => value !== undefined,
      ),
    );
    const child = spawn(program, argumentList, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stdout.on('data', () => undefined);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, limit);
    function finish(status: number | null): void {
      clearTimeout(timer);
      resolve({
        status,
        timedOut,
        stderrTail: stderr.split(/\r?\n/).filter(Boolean).slice(-20),
        stubLines: stubLines().slice(before),
      });
    }
    child.on('error', error => {
      stderr += `spawn error: ${String(error)}\n`;
      finish(null);
    });
    child.on('close', status => {
      finish(status);
    });
  });
}

/** The output of a short program, for the versions and paths the result names. */
function quick(
  program: string,
  argumentList: readonly string[],
  limit = 60_000,
): string {
  const result = spawnSync(program, argumentList, {
    encoding: 'utf8',
    timeout: limit,
  });
  return result.error === undefined
    ? `${result.stdout}${result.stderr}`.trim()
    : String(result.error);
}

/** Prints a run's facts under `step`. */
function report(step: string, facts: RunFacts): void {
  record(
    step,
    `exit ${String(facts.status)}${facts.timedOut ? ' (timed out)' : ''}; stub ran ${String(facts.stubLines.length)} time(s)`,
  );
  for (const line of facts.stubLines) {
    record(step, `stub ${line}`);
  }
  for (const line of facts.stderrTail) {
    record(step, `stderr ${line}`);
  }
}

/** Step 1: git asks the launcher for an http server's user name and password. */
async function measureGit(launcher: string): Promise<void> {
  record('1', `git --version: ${quick('git', ['--version'])}`);
  record(
    '1',
    `where git: ${quick('where.exe', ['git']).replace(/\r?\n/g, ' ; ')}`,
  );
  const headers: string[] = [];
  const server = createServer((request, response) => {
    headers.push(request.headers.authorization ?? '(none)');
    response.writeHead(401, {'WWW-Authenticate': 'Basic realm="m"'});
    response.end();
  });
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = (server.address() as AddressInfo).port;
  const facts = await run(
    'git',
    [
      '-c',
      'credential.helper=',
      'clone',
      `http://127.0.0.1:${String(port)}/r.git`,
      path.join(WORK, 'clone'),
    ],
    {GIT_ASKPASS: launcher, GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS: undefined},
  );
  server.close();
  report('1', facts);
  for (const header of headers) {
    const decoded = header.startsWith('Basic ')
      ? Buffer.from(header.slice(6), 'base64').toString('utf8')
      : header;
    record('1', `server got Authorization: ${header} (${decoded})`);
  }
}

/** The job's sshd: its client key, its log and a way to stop it. */
interface Sshd {
  key: string;
  log: string;
  stop(): void;
}

/** The OpenSSH Server's set-up: the capability, keys of the job's own and sshd on port 2222. */
function startSshd(): Sshd | undefined {
  const install = quick(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      'Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Format-List',
    ],
    900_000,
  );
  for (const line of install.split(/\r?\n/).filter(Boolean)) {
    record('2', `install ${line}`);
  }
  const sshd = path.join(OPENSSH, 'sshd.exe');
  if (!existsSync(sshd)) {
    record('2', `no ${sshd}`);
    return undefined;
  }
  const folder = path.join(WORK, 'sshd');
  mkdirSync(folder);
  const hostKey = path.join(folder, 'host_key');
  const key = path.join(folder, 'client_key');
  const keygen = path.join(OPENSSH, 'ssh-keygen.exe');
  record(
    '2',
    `host key: ${quick(keygen, ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey]) || 'made'}`,
  );
  record(
    '2',
    `client key: ${quick(keygen, ['-q', '-t', 'ed25519', '-N', 'secret', '-f', key]) || 'made'}`,
  );
  const authorized = path.join(folder, 'authorized_keys');
  writeFileSync(authorized, readFileSync(`${key}.pub`, 'utf8'));
  const config = path.join(folder, 'sshd_config');
  writeFileSync(
    config,
    [
      `Port ${String(SSH_PORT)}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${configPath(hostKey)}`,
      'PubkeyAuthentication yes',
      'PasswordAuthentication no',
      `AuthorizedKeysFile ${configPath(authorized)}`,
      'StrictModes no',
      `PidFile ${configPath(path.join(folder, 'sshd.pid'))}`,
      '',
    ].join('\n'),
  );
  record('2', `sshd -V: ${quick(sshd, ['-V'])}`);
  const log = path.join(folder, 'sshd.log');
  const daemon = spawn(sshd, ['-D', '-e', '-f', config], {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let lines = '';
  daemon.stderr.setEncoding('utf8');
  daemon.stderr.on('data', (chunk: string) => {
    lines += chunk;
    writeFileSync(log, lines);
  });
  daemon.on('error', error => {
    record('2', `sshd spawn error: ${String(error)}`);
  });
  daemon.on('exit', status => {
    record('2', `sshd exited ${String(status)}`);
  });
  return {
    key,
    log,
    stop: () => {
      daemon.kill();
    },
  };
}

/** Step 2: ssh asks the launcher for the host key and for the key's passphrase. */
async function measureSsh(launcher: string): Promise<Sshd | undefined> {
  record('2', `ssh -V: ${quick(SSH_CLIENT, ['-V'])}`);
  record(
    '2',
    `where ssh: ${quick('where.exe', ['ssh']).replace(/\r?\n/g, ' ; ')}`,
  );
  const started = startSshd();
  if (started === undefined) {
    return undefined;
  }
  await new Promise(resolve => setTimeout(resolve, 3000));
  const askpass = {
    SSH_ASKPASS: launcher,
    SSH_ASKPASS_REQUIRE: 'force',
    DISPLAY: ':0',
  };
  const target = `${USER}@127.0.0.1`;
  const common = [
    '-o',
    'IdentitiesOnly=yes',
    '-i',
    started.key,
    '-p',
    String(SSH_PORT),
  ];
  const emptyKnown = path.join(WORK, 'known_hosts_a');
  writeFileSync(emptyKnown, '');
  report(
    '2a',
    await run(
      SSH_CLIENT,
      [
        '-v',
        '-o',
        'StrictHostKeyChecking=ask',
        '-o',
        `UserKnownHostsFile=${configPath(emptyKnown)}`,
        ...common,
        target,
        'exit',
      ],
      askpass,
    ),
  );
  const known = path.join(WORK, 'known_hosts_b');
  writeFileSync(
    known,
    `${quick(path.join(OPENSSH, 'ssh-keyscan.exe'), [
      '-p',
      String(SSH_PORT),
      '127.0.0.1',
    ])
      .split(/\r?\n/)
      .filter(line => line.startsWith('['))
      .join('\n')}\n`,
  );
  record(
    '2b',
    `known hosts lines: ${String(readFileSync(known, 'utf8').split('\n').filter(Boolean).length)}`,
  );
  report(
    '2b',
    await run(
      SSH_CLIENT,
      [
        '-o',
        'StrictHostKeyChecking=ask',
        '-o',
        `UserKnownHostsFile=${configPath(known)}`,
        ...common,
        target,
        'exit',
      ],
      askpass,
    ),
  );
  return started;
}

/** Step 2c: docker's ssh:// connection asks the launcher, through the user's ssh_config entry for the address. */
async function measureDocker(launcher: string, started: Sshd): Promise<void> {
  record('2c', `docker --version: ${quick('docker', ['--version'])}`);
  record(
    '2c',
    `where ssh (docker's): ${quick('where.exe', ['ssh']).replace(/\r?\n/g, ' ; ')}`,
  );
  const folder = path.join(homedir(), '.ssh');
  const config = path.join(folder, 'config');
  const saved = `${config}.before-5989`;
  mkdirSync(folder, {recursive: true});
  if (existsSync(config)) {
    renameSync(config, saved);
  }
  const emptyKnown = path.join(WORK, 'known_hosts_c');
  writeFileSync(emptyKnown, '');
  writeFileSync(
    config,
    [
      'Host 127.0.0.1',
      `  UserKnownHostsFile ${configPath(emptyKnown)}`,
      '  StrictHostKeyChecking ask',
      `  IdentityFile ${configPath(started.key)}`,
      '  IdentitiesOnly yes',
      '',
    ].join('\n'),
  );
  try {
    report(
      '2c',
      await run(
        'docker',
        ['-H', `ssh://${USER}@127.0.0.1:${String(SSH_PORT)}`, 'version'],
        {SSH_ASKPASS: launcher, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0'},
      ),
    );
  } finally {
    rmSync(config);
    if (existsSync(saved)) {
      renameSync(saved, config);
    }
  }
}

/** Prints `icacls` of `target`, line by line, under `step`. */
function recordIcacls(step: string, target: string): void {
  for (const line of quick('icacls', [target]).split(/\r?\n/).filter(Boolean)) {
    record(step, `icacls ${line}`);
  }
}

/**
 * Step 3: the ACL of the launcher's folder and of the launcher, by `icacls` and by `Get-Acl` from `pwsh`, and `icacls`
 * of the folder the launcher's folder is made in.
 */
function measureAcl(launcher: string): void {
  const folder = path.dirname(launcher);
  for (const target of [folder, launcher]) {
    recordIcacls('3', target);
    const access = quick('pwsh', [
      '-NoProfile',
      '-Command',
      `$acl = Get-Acl -LiteralPath '${target.replaceAll("'", "''")}'; "Owner: $($acl.Owner)"; "Inheritance protected: $($acl.AreAccessRulesProtected)"; $acl.Access | Format-List`,
    ]);
    for (const line of access.split(/\r?\n/).filter(Boolean)) {
      record('3', `Get-Acl ${line}`);
    }
  }
  recordIcacls('3 above', path.dirname(folder));
}

const stub = path.join(WORK, 'stub', 'stub.cjs');
mkdirSync(path.dirname(stub));
writeFileSync(stub, STUB_TEXT);
const launcher = await installLauncher(
  nodeLauncherFiles,
  runtimeFolder(process.platform, process.env, tmpdir()),
  process.execPath,
  stub,
);
record('0', `launcher ${launcher}`);
record('0', `launcher text: ${JSON.stringify(readFileSync(launcher, 'utf8'))}`);
for (const target of [path.dirname(launcher), launcher]) {
  record('0', `mode ${(statSync(target).mode & 0o777).toString(8)} ${target}`);
}
if (!process.argv.includes('acl')) {
  const direct = spawnSync(launcher, [], {encoding: 'utf8', timeout: 60_000});
  record(
    '0',
    `node spawnSync(launcher): status ${String(direct.status)}; ${direct.error === undefined ? 'no error' : String(direct.error)}`,
  );
  await measureGit(launcher);
  const started = await measureSsh(launcher);
  if (started !== undefined) {
    await measureDocker(launcher, started);
    for (const line of (existsSync(started.log)
      ? readFileSync(started.log, 'utf8')
      : ''
    )
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-30)) {
      record('2', `sshd ${line}`);
    }
    started.stop();
  }
}
measureAcl(launcher);
record('end', 'done');
process.exit(0);
